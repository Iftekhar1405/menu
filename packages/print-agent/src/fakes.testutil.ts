import type { ClaimResponse, JobRow, JobsResponse, ResultBody } from "@menu/shared";
import { createAgent } from "./agent";
import { ApiError, type Agent, type AgentStatus, type ApiPort, type ClockPort, type PrinterPort, type Submission, type TicketUpdate } from "./ports";

const settle = async () => { for (let n = 0; n < 20; n++) await new Promise((r) => setImmediate(r)); };

/** Time that moves only when told to. */
export class FakeClock implements ClockPort {
  private t = 1_000_000;
  private timers: { at: number; wake: () => void }[] = [];
  /** What somebody did to the PC's clock. */
  setBy = 0;
  now = () => this.t + this.setBy;
  monotonic = () => this.t;
  sleep(ms: number) {
    let wake!: () => void;
    const done = new Promise<void>((r) => (wake = r));
    const timer = { at: this.t + ms, wake };
    this.timers.push(timer);
    return { done, cancel: () => { this.timers = this.timers.filter((x) => x !== timer); wake(); } };
  }
  async advance(ms: number) {
    const end = this.t + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = Math.max(this.t, next.at);
      next.wake();
      await settle();
    }
    this.t = end;
  }
}

/** Behaves as the real endpoints do: see apps/api/src/print-agent. */
export class FakeServer implements ApiPort {
  tickets = new Map<string, { row: JobRow; status: string; attempt: number; asked: boolean; pressed: boolean; missed: boolean; receipts: string[] }>();
  reports: { receiptId: string; result: ResultBody }[] = [];
  claims: string[] = [];
  states: string[] = [];
  /** Set to make a call fail: a status, or "offline". */
  fail: Partial<Record<"jobs" | "claim" | "report", number | "offline">> = {};
  loseNextClaimReply = false;
  realtime: JobsResponse["realtime"] = null;
  /** The server's own clock. Tickets fire at noon. */
  now = "2026-12-23T12:00:05.000Z";

  fire(eventId: string, table = `T${eventId}`) {
    const row: JobRow = { eventId, type: "kot", at: "2026-12-23T12:00:00.000Z", tableLabel: table, token: 1, kotNumber: Number(eventId), error: null, askedAgain: false };
    this.tickets.set(eventId, { row, status: "waiting", attempt: 0, asked: false, pressed: false, missed: false, receipts: [] });
  }
  private trip(call: "jobs" | "claim" | "report") {
    const f = this.fail[call];
    if (f === "offline") throw new Error("fetch failed");
    if (f) throw new ApiError(f, `HTTP ${f}`);
  }
  async jobs(state: string): Promise<JobsResponse> {
    this.trip("jobs");
    this.states.push(state);
    const rows = (s: string) => [...this.tickets.values()].filter((t) => t.status === s).map((t) => ({ ...t.row, askedAgain: t.asked || t.pressed }));
    return { waiting: rows("waiting"), missed: rows("missed"), failed: rows("failed"), unreported: rows("held"), now: this.now, realtime: this.realtime, minAppVersion: "0.1.0" };
  }
  async claim(eventId: string): Promise<ClaimResponse> {
    this.trip("claim");
    this.claims.push(eventId);
    const t = this.tickets.get(eventId);
    if (!t || (t.status !== "waiting" && t.status !== "held")) throw new ApiError(409, "not waiting");
    if (t.status === "waiting") {
      t.attempt++;
      t.pressed = false;
      t.status = "held";
      t.receipts.push(`${eventId}/${t.attempt}`);
    }
    if (this.loseNextClaimReply) { this.loseNextClaimReply = false; throw new Error("socket hang up"); }
    return { receiptId: t.receipts.at(-1)!, attempt: t.attempt, bytes: btoa(`ticket ${eventId} #${t.attempt}`) };
  }
  async report(receiptId: string, result: ResultBody) {
    this.trip("report");
    this.reports.push({ receiptId, result });
    const t = [...this.tickets.values()].find((x) => x.receipts.includes(receiptId))!;
    if (result.status === "queued") return;
    t.status =
      result.status === "printed" ? "done"
      : result.status === "failed" && result.retryable === false ? "failed"
      : t.missed && !t.asked ? "missed" : "waiting";
    t.asked = false;
  }
  async printAgain(eventId: string) {
    const t = this.tickets.get(eventId)!;
    if (t.status === "held") t.asked = true;
    else { t.status = "waiting"; t.pressed = true; }
  }
  said(eventId: string) { return this.reports.filter((r) => r.receiptId.startsWith(`${eventId}/`)).map((r) => r.result.status); }
}

export class FakePrinter implements PrinterPort {
  printed: string[] = [];
  submitted: string[] = [];
  next: Submission[] = [];
  /** What check() and cancel() answer. */
  queue: "waiting" | "done" | "removed" | "unknown" = "waiting";
  cancels: string[] = [];
  canCancel = true;
  before: () => Promise<void> = async () => {};
  async submit(bytes: Uint8Array) {
    const text = String.fromCharCode(...bytes);
    this.submitted.push(text);
    await this.before();
    const s = this.next.shift() ?? { state: "done" as const };
    if (s.state === "done") this.printed.push(text);
    return s;
  }
  async check() { return this.queue; }
  async cancel(ref: string) { this.cancels.push(ref); return this.canCancel; }
}

export class FakeStorage {
  text: string | null = null;
  writes: string[] = [];
  broken = false;
  async read() { return this.text; }
  async write(t: string) { if (this.broken) throw new Error("disk full"); this.text = t; this.writes.push(t); }
}

export class FakeRealtime {
  ping: () => void = () => {};
  up: (up: boolean) => void = () => {};
  topics: string[] = [];
  open = 0;
  connect(to: { topic: string }, onPing: () => void, onState: (up: boolean) => void) {
    this.topics.push(to.topic); this.ping = onPing; this.up = onState; this.open++;
    return () => { this.open--; };
  }
}

/** A machine and everything around it. `restart` is a power cut: only the disk survives. */
export class Rig {
  clock = new FakeClock(); printer = new FakePrinter(); storage = new FakeStorage(); realtime = new FakeRealtime();
  statuses: { s: AgentStatus; detail?: string }[] = [];
  tickets: TicketUpdate[] = [];
  past: string[] = [];
  notices: string[] = [];
  onTicket: (t: TicketUpdate) => void = () => {};
  agent: Agent;
  constructor(public server = new FakeServer(), disk: string | null = null) {
    this.storage.text = disk;
    this.agent = this.make();
  }
  private make() {
    return createAgent(
      { printer: this.printer, storage: this.storage, api: this.server, clock: this.clock, realtime: this.realtime },
      { status: (s, detail) => this.statuses.push({ s, detail }), ticket: (t, past) => { if (past) this.past.push(t.eventId); this.tickets.push(t); this.onTicket(t); }, notice: (k) => this.notices.push(k) },
    );
  }
  get status() { return this.statuses.at(-1)?.s; }
  async start() { await this.agent.start(); await this.clock.advance(0); }
  run(ms: number) { return this.clock.advance(ms); }
  /** Pulls the plug: the old agent keeps nothing and can touch nothing. */
  async restart() {
    this.server.fail = {};
    const disk = this.storage.text;
    this.storage = Object.assign(new FakeStorage(), { text: disk });
    this.clock = new FakeClock();
    this.printer = Object.assign(new FakePrinter(), { printed: this.printer.printed, submitted: this.printer.submitted, queue: this.printer.queue });
    this.agent = this.make();
    await this.start();
  }
}
