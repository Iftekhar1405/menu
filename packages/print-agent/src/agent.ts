import type { ClaimResponse, JobRow, JobsResponse } from "@menu/shared";
import { fromBase64 } from "./base64";
import { Journal, LocalError, type Entry } from "./journal";
import {
  ApiError,
  type Agent,
  type AgentEvents,
  type AgentPorts,
  type AgentStatus,
  type Submission,
} from "./ports";

const POLL_MS = 5_000;
/** The server will say when there is work; this only catches what it could not. */
const POLL_LISTENING_MS = 30_000;
/** Then every sixty, until the server stops offering it at thirty minutes. */
const RETRY_MS = [10_000, 30_000, 60_000];
/** How long a ticket may sit in the system's queue before it counts as stuck. */
const STUCK_MS = 20_000;
const QUEUE_LOOK_MS = 1_000;
/** How often a printer no longer in use is asked to give a ticket back. */
const TAKE_BACK_MS = 60_000;
/** A ticket this old is wanted by nobody who has not asked for it. */
const GIVE_UP_MS = 30 * 60_000;

/** Removed from the shop's list of machines, or moved to another PC. */
class Unpaired extends Error {}

/**
 * Prints what the server offers, one ticket at a time.
 *
 * Paper cannot be taken back and cannot be confirmed, so two rules hold
 * everything here together. Whatever is about to happen to a ticket is
 * written down before it happens. And a ticket is sent to the printer again
 * only through a new claim, which is where the server marks a possible second
 * copy as one.
 */
export function createAgent(ports: AgentPorts, events: AgentEvents): Agent {
  const { printer, api, clock, realtime } = ports;
  const journal = new Journal(ports.storage);
  const quietly = <A extends unknown[]>(f?: (...a: A) => void) => (...a: A) => {
    try {
      f?.(...a);
    } catch {
      // Theirs to log. A ticket is in hand.
    }
  };
  const on = {
    status: quietly(events.status),
    ticket: quietly(events.ticket),
    notice: quietly(events.notice),
    jobs: quietly(events.jobs),
  };

  const retries = new Map<string, { tries: number; at: number }>();

  let running: Promise<void> | null = null;
  let stopped = false;
  let woken = false;
  let sleeping: { cancel(): void } | null = null;

  /** Asked for by a person, and heard: each press gets one try straight away. */
  const heard = new Set<string>();
  /** When each queued ticket went in, by the clock that only goes up. */
  const queuedAt = new Map<string, number>();
  /** When a ticket left behind is next asked back. */
  const takeBackAt = new Map<string, number>();
  /** Asked back from the queue, which can take its time over it. */
  const askedBack = new Set<string>();
  /** A ticket the server would not hand over, and what it said. */
  let refusal: { eventId: string; why: string } | null = null;

  /** While a ticket is stuck, the queue is looked at more often than the server. */
  let askServerAt = 0;
  let printerTrouble: string | null = null;
  let listening = false;
  let topic: string | null = null;
  let disconnect = () => {};
  let shown = "";

  function status(s: AgentStatus, detail?: string) {
    const key = `${s}|${detail ?? ""}`;
    if (key === shown) return;
    shown = key;
    on.status(s, detail);
  }

  function wake() {
    woken = true;
    sleeping?.cancel();
  }

  /** Any call to the server. Being told we are not known ends everything. */
  async function ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 410)) throw new Unpaired();
      throw err;
    }
  }

  function later(eventId: string) {
    const tries = retries.get(eventId)?.tries ?? 0;
    retries.set(eventId, {
      tries: tries + 1,
      at: clock.monotonic() + RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]!,
    });
  }

  const due = (eventId: string) => (retries.get(eventId)?.at ?? -Infinity) <= clock.monotonic();
  const isOver = (e: Entry) =>
    e.state === "printed" || e.state === "failed" || e.state === "uncertain";

  /** Writes down how a ticket ended. The next pass tells the server. */
  async function end(
    e: Entry,
    state: "printed" | "failed" | "uncertain",
    error?: string,
    retryable = true,
  ) {
    if (state === "printed") {
      retries.delete(e.row.eventId);
      printerTrouble = null;
    } else {
      later(e.row.eventId);
      printerTrouble = error ?? null;
    }
    const over: Entry = { ...e, state, error, retryable };
    on.ticket({ ...e.row, error: error ?? null, status: state });
    await journal.set(over);
  }

  /** False when the server is there but would not take one of them. */
  async function tellServer(): Promise<boolean> {
    let ok = true;
    for (const e of journal.all().filter(isOver)) {
      try {
        await ask(() =>
          api.report(e.receiptId!, {
            status: e.state as "printed" | "failed" | "uncertain",
            ...(e.error ? { error: e.error.slice(0, 300) } : {}),
            ...(e.state === "failed" ? { retryable: e.retryable ?? true } : {}),
          }),
        );
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        if (err.status >= 500) {
          ok = false;
          continue;
        }
        // It will never take this one, so there is no more to say about it.
      }
      await journal.finish(e.row.eventId, {
        ...e.row,
        error: e.error ?? null,
        status: e.state as "printed" | "failed" | "uncertain",
      });
    }
    return ok;
  }

  /** Null when the server would not hand it over; it is tried again later. */
  async function claim(row: JobRow): Promise<ClaimResponse | null> {
    try {
      return await ask(() => api.claim(row.eventId));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      later(row.eventId);
      // Below 500 it is not ours to have. Above, it may be, and we may hold it.
      if (err.status < 500) {
        refusal = { eventId: row.eventId, why: err.message };
        await journal.finish(row.eventId);
      }
      return null;
    }
  }

  /** `leftover`: asked for some time ago, and no answer was heard. */
  async function print(row: JobRow, leftover: boolean, now: string) {
    // Before asking, so that a lost reply is not a lost ticket.
    await journal.set({ row, state: "claimed" });
    const claimed = await claim(row);
    if (!claimed) return;
    if ("skipped" in claimed) {
      const update = { ...row, status: "cancelled" as const };
      on.ticket(update);
      await journal.finish(row.eventId, update);
      return;
    }

    const bytes = fromBase64(claimed.bytes);
    const held: Entry = { row, state: "claimed", receiptId: claimed.receiptId };
    if (leftover && Date.parse(now) - Date.parse(row.at) >= GIVE_UP_MS) {
      // It went stale while we could not hear. Given back, it is listed as
      // missed, or offered afresh if somebody has asked for it.
      await end(held, "failed", "This PC was offline for too long");
      retries.delete(row.eventId);
      printerTrouble = null;
      return;
    }
    try {
      await journal.set({ ...held, state: "sending" });
    } catch (err) {
      // Not written down, so not sent.
      await journal.set(held).catch(() => {});
      throw err;
    }
    on.ticket({ ...row, status: "printing" });

    let s: Submission;
    try {
      s = await printer.submit(bytes, `${row.type === "bill" ? "Bill" : "KOT"} ${row.kotNumber} - Table ${row.tableLabel}`);
    } catch (err) {
      s = { state: "uncertain", error: describe(err) };
    }
    switch (s.state) {
      case "done":
        return end(held, "printed");
      case "refused":
        return end(held, "failed", s.error);
      case "uncertain":
        return end(held, "uncertain", s.error);
      case "queued":
        queuedAt.set(row.eventId, clock.monotonic());
        return journal.set({ ...held, state: "queued", ref: s.ref, since: clock.now() });
    }
  }

  /** How long it has been in the system's queue. After a restart, the clock on the wall is all there is. */
  function inQueue(e: Entry): number {
    let from = queuedAt.get(e.row.eventId);
    if (from === undefined) {
      from = clock.monotonic() - Math.max(0, clock.now() - e.since!);
      queuedAt.set(e.row.eventId, from);
    }
    return clock.monotonic() - from;
  }

  /** What went wrong was the last printer's doing: the one in use may try at once. */
  function forgive(e: Entry) {
    retries.delete(e.row.eventId);
    printerTrouble = null;
  }

  /**
   * The ticket in the system's queue. How long to wait before looking again,
   * or "stuck" once it has been there too long to be printing.
   */
  async function watchQueue(e: Entry, behind: boolean): Promise<number | "stuck"> {
    const found = await printer.check(e.ref!).catch(() => "waiting" as const);
    if (found === "done") {
      await end(e, "printed");
      return 0;
    }
    if (found === "removed" && askedBack.delete(e.row.eventId)) {
      await end(e, "uncertain", "Taken out of a stuck printer queue");
      if (behind) forgive(e);
      return 0;
    }
    if (found === "removed") {
      await end(e, "failed", "Removed from the printer's queue", false);
      return 0;
    }
    if (found === "unknown") {
      await end(e, "uncertain", "It left the printer's queue while nobody was watching");
      printerTrouble = null;
      return 0;
    }
    const waited = inQueue(e);
    if (waited < STUCK_MS) return Math.min(QUEUE_LOOK_MS, STUCK_MS - waited);
    const why = "The printer is not responding";
    // Every time, not only the first: after a restart it is still stuck.
    if (!behind) printerTrouble = why;
    if (!e.toldQueued && clock.monotonic() >= askServerAt) {
      askServerAt = clock.monotonic() + POLL_MS;
      on.ticket({ ...e.row, error: why, status: "queued" });
      if (!behind) status("printer-problem", why);
      const refused = await ask(() =>
        api.report(e.receiptId!, { status: "queued", error: why }),
      ).then(
        () => false,
        (err) => {
          if (!(err instanceof ApiError)) throw err;
          return err.status >= 500;
        },
      );
      if (!refused) await journal.set({ ...e, toldQueued: true });
    }
    return "stuck";
  }

  /**
   * Out of the queue first, and surely out, or a second copy would follow the
   * first from the same printer.
   */
  async function takeBack(e: Entry): Promise<boolean> {
    askedBack.add(e.row.eventId);
    if (!(await printer.cancel(e.ref!).catch(() => false))) return false;
    askedBack.delete(e.row.eventId);
    await end(e, "uncertain", "Taken out of a stuck printer queue");
    return true;
  }

  function listen(to: JobsResponse["realtime"]) {
    if ((to?.topic ?? null) === topic) return;
    disconnect();
    disconnect = () => {};
    listening = false;
    topic = to?.topic ?? null;
    if (!to) return;
    disconnect = realtime.connect(to, wake, (up) => {
      listening = up;
      // Whatever happened while it was down went unheard.
      wake();
    });
  }

  /** One look for work. Returns how long to wait before the next. */
  async function pass(sought: boolean): Promise<number> {
    // Before anything that needs the server, which may not be there.
    let queued: Entry | undefined;
    let anyBehind = false;
    for (const e of journal.all().filter((x) => x.state === "queued")) {
      const behind = printer.leftBehind?.(e.ref!) ?? false;
      const wait = await watchQueue(e, behind);
      if (wait !== "stuck") return wait;
      if (!behind) {
        queued = e;
        continue;
      }
      anyBehind = true;
      const id = e.row.eventId;
      if (clock.monotonic() < (takeBackAt.get(id) ?? -Infinity)) continue;
      takeBackAt.set(id, clock.monotonic() + TAKE_BACK_MS);
      if (await takeBack(e)) {
        forgive(e);
        return 0;
      }
    }
    if (queued) {
      const early = askServerAt - clock.monotonic();
      if (early > 0 && !sought) return Math.min(QUEUE_LOOK_MS, early);
      askServerAt = clock.monotonic() + POLL_MS;
    }

    const told = await tellServer();

    const jobs = await ask(() => api.jobs(printerTrouble ? "not-responding" : "ready"));
    on.jobs(jobs);
    listen(jobs.realtime);
    if (!told) status("offline");
    else if (printerTrouble) status("printer-problem", printerTrouble);
    else if (refusal && jobs.waiting.some((j) => j.eventId === refusal!.eventId)) {
      status("printer-problem", refusal.why);
    }
    else status("working");

    if (queued) {
      const asked = jobs.unreported.some((j) => j.eventId === queued.row.eventId && j.askedAgain);
      if (asked || inQueue(queued) >= GIVE_UP_MS) {
        if (await takeBack(queued)) {
          if (asked) retries.delete(queued.row.eventId);
          return 0;
        }
      }
      // Nothing else is sent meanwhile: it would all burst out together.
      return QUEUE_LOOK_MS;
    }

    for (const row of jobs.unreported) {
      if (journal.has(row.eventId) || !due(row.eventId)) continue;
      // Ours, but not in the journal, so the journal was lost and with it
      // whether this printed. Claiming again gives the same receipt.
      const c = await claim(row);
      if (!c || "skipped" in c) continue;
      await end(
        { row, state: "claimed", receiptId: c.receiptId },
        "uncertain",
        "This PC lost its record of the ticket",
      );
      retries.delete(row.eventId);
      printerTrouble = null;
      return 0;
    }

    for (const { eventId, askedAgain } of jobs.waiting) {
      if (!askedAgain) heard.delete(eventId);
      else if (!heard.has(eventId)) {
        heard.add(eventId);
        retries.delete(eventId);
      }
    }
    const wanted = [
      ...journal.all().filter((e) => e.state === "claimed").map((e) => ({ row: e.row, leftover: true })),
      ...jobs.waiting.filter((j) => !journal.has(j.eventId)).map((row) => ({ row, leftover: false })),
    ];
    const next = wanted.find((j) => due(j.row.eventId));
    if (next) {
      await print(next.row, next.leftover, jobs.now);
      return 0;
    }

    const soonest = Math.min(...wanted.map((j) => retries.get(j.row.eventId)!.at - clock.monotonic()));
    return Math.min(listening && !anyBehind ? POLL_LISTENING_MS : POLL_MS, soonest);
  }

  async function loop() {
    while (!stopped) {
      let wait: number;
      const sought = woken;
      woken = false;
      try {
        wait = await pass(sought);
      } catch (err) {
        if (err instanceof Unpaired) {
          stopped = true;
          await journal.clear().catch(() => {});
          status("unpaired");
          break;
        }
        // Not reached is one thing; this PC failing to do its part another.
        if (err instanceof LocalError) status("printer-problem", err.message);
        else status("offline");
        const stuck = journal.all().some((e) => e.state === "queued");
        wait = stuck ? QUEUE_LOOK_MS : POLL_MS;
      }
      if (wait <= 0 || woken || stopped) continue;
      const nap = clock.sleep(wait);
      sleeping = nap;
      await nap.done;
      sleeping = null;
    }
    disconnect();
  }

  return {
    async start() {
      if (running) return;
      const whole = await journal.load();
      if (!whole) on.notice("journal-damaged");
      for (const t of journal.recent()) on.ticket(t, true);
      for (const e of journal.all().filter((x) => x.state === "sending")) {
        // In memory even if the disk is full, which is what stops a second copy.
        await end(e, "uncertain", "The PC stopped while this was printing").catch(() => {});
        retries.delete(e.row.eventId);
        printerTrouble = null;
      }
      running = loop();
    },
    async stop() {
      stopped = true;
      wake();
      await running;
    },
    wake,
    async printAgain(eventId) {
      await api.printAgain(eventId);
      retries.delete(eventId);
      wake();
    },
  };
}

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));
