import type { JobsResponse, PairInput, PairResponse, PrinterInput } from "@menu/shared";
import {
  ApiError,
  createAgent,
  type Agent,
  type AgentStatus,
  type ClockPort,
  type PrinterPort,
  type RealtimePort,
  type Submission,
  type TicketUpdate,
} from "@menu/print-agent";
import { networkPrinter, type HttpApi } from "@menu/print-agent/node";
import { printerOf, windowsPrinter, type PrinterInfo, type Spool } from "../spool/port";
import type { Config, Store } from "./store";
import { isOlder, recentFirst, type Alert, type AppView } from "./view";

export type { Alert, AppView } from "./view";

/** How often a PC with no printer chosen says so, and hears if it was removed. */
const NOT_SET_MS = 15_000;
/** How long a test ticket may sit in Windows before the printer counts as off. */
const TEST_MS = 10_000;
const TEST_LOOK_MS = 200;
/** Until this PC's own files are tried again. */
const TRY_AGAIN_MS = 10_000;

/** Something to put in front of a person. The window has words for each code. */
export class AppError extends Error {
  constructor(
    readonly code: "offline" | "bad-port" | "removed" | "no-printer",
    message: string,
  ) {
    super(message);
  }
}

export interface ControllerDeps {
  server: {
    pair(input: PairInput): Promise<PairResponse>;
    api(token: string): HttpApi;
  };
  store: Store;
  spool: Spool;
  clock: ClockPort;
  realtime: RealtimePort;
  version: string;
  log(line: string): void;
}

export interface Controller {
  start(): Promise<void>;
  stop(): Promise<void>;
  view(): AppView;
  pair(code: string): Promise<void>;
  printers(): Promise<PrinterInfo[]>;
  setPrinter(p: PrinterInput): Promise<void>;
  test(): Promise<Submission>;
  printAgain(eventId: string): Promise<void>;
  dismissNotice(): void;
  /** The PC woke up. */
  resumed(): void;
  /**
   * When the last ticket ended, on the clock's monotonic(), or null while one
   * is on its way. All that an update needs to know.
   */
  idleSince(): number | null;
}

/** Everything the app decides, with nothing of Electron in it. */
export function createController(
  d: ControllerDeps,
  onView: (v: AppView) => void,
  onAlert: (a: Alert) => void,
): Controller {
  const { store, spool, clock, log } = d;

  let config: Config = { stationName: null, printer: null, language: null, channel: null };
  let api: HttpApi | null = null;
  let agent: Agent | null = null;
  let closed = false;

  let status: AgentStatus = "offline";
  let detail: string | null = null;
  let journalDamaged = false;
  let jobs: JobsResponse | null = null;
  const tickets = new Map<string, TicketUpdate>();
  const inHand = new Set<string>();
  let endedAt = clock.monotonic();
  let testing = false;

  /** Tickets already announced as not printed. */
  const announced = new Set<string>();
  /** People know that the printer has a problem. */
  let troubleKnown = false;

  function view(): AppView {
    return {
      screen: !api ? "pair" : config.printer ? "running" : "setup",
      stationName: config.stationName,
      status,
      detail,
      journalDamaged,
      printer: config.printer,
      recent: recentFirst(tickets.values()),
      missed: jobs?.missed ?? [],
      failed: jobs?.failed ?? [],
      updateNeeded: jobs !== null && isOlder(d.version, jobs.minAppVersion),
      version: d.version,
    };
  }
  const show = () => onView(view());

  /** One at a time: a ticket, a test and a change of printer never overlap. */
  let turn: Promise<unknown> = Promise.resolve();
  function alone<T>(work: () => Promise<T>): Promise<T> {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  }

  function portFor(p: PrinterInput): PrinterPort {
    if (p.transport === "windows") return windowsPrinter(p.name, spool);
    const cut = p.address!.lastIndexOf(":");
    return networkPrinter({ host: p.address!.slice(0, cut), port: Number(p.address!.slice(cut + 1)) });
  }

  /** The printer that the ticket in hand was drawn for: the paper has a width. */
  let drawnFor: PrinterInput | null = null;
  const printer: PrinterPort = {
    submit: (bytes, title) => alone(() => portFor(drawnFor!).submit(bytes, title)),
    // Only Windows queues anything, and what it queued stays where it is,
    // whichever printer has been chosen since.
    check: (ref) => spool.check(ref),
    cancel: (ref) => spool.cancel(ref),
    leftBehind: (ref) => config.printer?.transport !== "windows" || config.printer.name !== printerOf(ref),
  };

  function onStatus(s: AgentStatus, why?: string) {
    log(`status ${s}${why ? `: ${why}` : ""}`);
    if (s === "unpaired") return forget();
    status = s;
    detail = why ?? null;
    if (s === "working") troubleKnown = false;
    if (s === "printer-problem" && !troubleKnown) {
      troubleKnown = true;
      onAlert({ kind: "printer-stopped", detail: why ?? "" });
    }
    show();
  }

  function onTicket(t: TicketUpdate, past?: boolean) {
    tickets.set(t.eventId, t);
    if (past) return show();
    log(`ticket ${t.eventId} ${t.type} ${t.status}${t.error ? `: ${t.error}` : ""}`);
    if (t.status === "printing" || t.status === "queued") inHand.add(t.eventId);
    else {
      inHand.delete(t.eventId);
      endedAt = clock.monotonic();
    }
    if (t.status === "printed" || t.status === "cancelled") announced.delete(t.eventId);
    if ((t.status === "failed" || t.status === "uncertain") && !announced.has(t.eventId)) {
      announced.add(t.eventId);
      troubleKnown = true;
      onAlert({ kind: "ticket-failed", ticket: t });
    }
    show();
  }

  /** Changes of what is running happen in order, each after the last is done. */
  let changing: Promise<void> = Promise.resolve();
  function change(work: () => Promise<void>): Promise<void> {
    const mine = changing.then(work);
    changing = mine.catch(() => {});
    return mine;
  }

  async function run() {
    const old = agent;
    agent = null;
    await old?.stop();
    stopWaiting();
    if (closed || !api) return;
    if (!config.printer) return waitForPrinter(api);

    const mine = api;
    const next = createAgent(
      {
        printer,
        storage: store.journal,
        clock,
        realtime: d.realtime,
        api: {
          jobs: (s) => mine.jobs(s),
          claim: (id) =>
            alone(() => {
              drawnFor = config.printer;
              return mine.claim(id);
            }),
          report: (id, r) => mine.report(id, r),
          printAgain: (id) => mine.printAgain(id),
        },
      },
      {
        status: (s, why) => void (api === mine && onStatus(s, why)),
        ticket: (t, past) => void (api === mine && onTicket(t, past)),
        notice: () => {
          log("the record of tickets was damaged");
          journalDamaged = true;
          show();
        },
        jobs: (j) => {
          if (api !== mine) return;
          jobs = j;
          show();
        },
      },
    );
    try {
      await next.start();
    } catch (err) {
      // Another program can hold a file for a moment. Printing without the
      // record could print everything twice, so it waits, but not for good.
      log(`could not start printing: ${(err as Error).message}`);
      onStatus("printer-problem", "This PC could not read its record of tickets");
      return tryAgain();
    }
    agent = next;
  }

  function tryAgain() {
    let over = false;
    const nap = clock.sleep(TRY_AGAIN_MS);
    stopWaiting = () => {
      over = true;
      nap.cancel();
    };
    void nap.done.then(() => {
      if (!over) change(run).catch((err) => log(`could not start again: ${(err as Error).message}`));
    });
  }

  let stopWaiting = () => {};
  /** Paired and no printer yet: the shop's settings page should say so. */
  function waitForPrinter(mine: HttpApi) {
    let over = false;
    let nap: ReturnType<ClockPort["sleep"]> | null = null;
    stopWaiting = () => {
      over = true;
      nap?.cancel();
    };
    void (async () => {
      while (!over) {
        await mine.jobs("not-set").catch((err) => {
          if (!over && isRemoval(err)) forget();
        });
        if (over) return;
        nap = clock.sleep(NOT_SET_MS);
        await nap.done;
      }
    })();
  }

  const isRemoval = (err: unknown) => err instanceof ApiError && (err.status === 401 || err.status === 410);

  /** The shop removed this PC, or moved its place to another. */
  function forget() {
    if (!api) return;
    log("no longer paired");
    api = null;
    config = { ...config, stationName: null, printer: null };
    status = "unpaired";
    detail = null;
    clean();
    stopWaiting();
    show();
    void change(async () => {
      await run();
      await store.saveToken(null);
      await store.saveConfig({ stationName: null, printer: null });
      await store.journal.write("");
    }).catch((err) => log(`could not forget the pairing: ${(err as Error).message}`));
  }

  function clean() {
    jobs = null;
    tickets.clear();
    inHand.clear();
    announced.clear();
    troubleKnown = false;
    journalDamaged = false;
  }

  /** A call made because a person pressed something. */
  async function reach<T>(call: (a: HttpApi) => Promise<T>): Promise<T> {
    const mine = api;
    if (!mine) throw new AppError("removed", "This PC is not connected to a shop");
    try {
      return await call(mine);
    } catch (err) {
      if (isRemoval(err)) {
        forget();
        throw new AppError("removed", "This PC was removed from the shop");
      }
      throw err instanceof ApiError ? err : unreachable();
    }
  }
  const unreachable = () => new AppError("offline", "Could not reach the server. Check this PC's internet.");

  let pairing = false;

  return {
    view,
    printers: () => spool.printers(),

    async start() {
      config = await store.config();
      const token = await store.token();
      if (token) api = d.server.api(token);
      else config = { ...config, stationName: null, printer: null };
      log(`started ${d.version}, ${view().screen}`);
      show();
      await change(run);
    },

    async stop() {
      closed = true;
      await change(run);
    },

    async pair(code) {
      if (api || pairing) return;
      pairing = true;
      try {
        await changing;
        const p = await d.server
          .pair({ code, platform: "windows", appVersion: d.version })
          .catch((err) => {
            throw err instanceof ApiError ? err : unreachable();
          });
        // Tickets written down here belonged to another place, if any.
        await store.journal.write("");
        await store.saveToken(p.token);
        await store.saveConfig({ stationName: p.stationName, printer: null });
        clean();
        config = { ...config, stationName: p.stationName, printer: null };
        api = d.server.api(p.token);
        status = "offline";
        log(`paired as station ${p.stationId}`);
        show();
        await change(run);
      } finally {
        pairing = false;
      }
    },

    async setPrinter(p) {
      const port = p.transport === "network" ? Number(p.address!.split(":").at(-1)) : 1;
      if (port < 1 || port > 65_535) throw new AppError("bad-port", "The port must be between 1 and 65535");
      await alone(async () => {
        await reach((a) => a.setPrinter(p));
        await store.saveConfig({ printer: p });
        config = { ...config, printer: p };
      });
      log(`printer ${p.transport}, ${p.paperWidth}mm`);
      show();
      // Afresh, so that what the last printer refused is tried right away.
      await change(run);
    },

    test: () =>
      alone(async () => {
        const p = config.printer;
        if (!p) throw new AppError("no-printer", "Choose a printer first");
        testing = true;
        try {
          const { bytes } = await reach((a) => a.test());
          const s = await portFor(p).submit(new Uint8Array(Buffer.from(bytes, "base64")), "Test print");
          if (s.state !== "queued") return s;
          const until = clock.monotonic() + TEST_MS;
          for (;;) {
            const found = await spool.check(s.ref).catch(() => "waiting" as const);
            if (found === "done") return { state: "done" };
            if (found === "removed") return { state: "refused", error: "Removed from the printer's queue" };
            if (found === "unknown") return { state: "uncertain", error: "Windows did not say what became of it" };
            if (clock.monotonic() >= until) break;
            await clock.sleep(TEST_LOOK_MS).done;
          }
          // Left there, it would come out in the middle of the next rush.
          return (await spool.cancel(s.ref))
            ? { state: "refused", error: "The printer is not responding" }
            : { state: "uncertain", error: "The printer is not responding" };
        } finally {
          testing = false;
          endedAt = clock.monotonic();
        }
      }),

    async printAgain(eventId) {
      const running = agent;
      if (!running) throw new AppError("removed", "This PC is not connected to a shop");
      announced.delete(eventId);
      await reach(() => running.printAgain(eventId));
    },

    dismissNotice() {
      journalDamaged = false;
      show();
    },

    resumed: () => agent?.wake(),

    idleSince() {
      if (testing || inHand.size) return null;
      if (view().screen !== "running") return endedAt;
      if (!jobs || jobs.waiting.length || jobs.unreported.length) return null;
      return endedAt;
    },
  };
}
