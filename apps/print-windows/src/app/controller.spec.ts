import { describe, expect, it } from "vitest";
import type { PairInput, PrinterInput } from "@menu/shared";
import { ApiError, type Submission } from "@menu/print-agent";
import { FakeClock, FakeRealtime, FakeServer, FakeStorage } from "../../../../packages/print-agent/src/fakes.testutil";
import type { Spool } from "../spool/port";
import type { JobState } from "../spool/watcher";
import { createController, type Alert, type AppView, type Controller } from "./controller";
import type { Config, Store } from "./store";

const EPSON: PrinterInput = { name: "EPSON", transport: "windows", paperWidth: 80 };
const BAR: PrinterInput = { name: "BAR", transport: "windows", paperWidth: 58 };

class Server extends FakeServer {
  token = "good";
  printer: PrinterInput | null = null;
  tests = 0;
  minAppVersion = "0.1.0";
  refusePrinter = false;
  paired: PairInput[] = [];
  removed = false;
  offline = false;
  private known() {
    if (this.offline) throw new Error("fetch failed");
    if (this.removed) throw new ApiError(410, "This machine was removed");
  }
  pair = async (input: PairInput) => {
    if (this.offline) throw new Error("fetch failed");
    if (input.code !== "ABCD2345") throw new ApiError(400, "That code is not right, or it has expired.");
    this.paired.push(input);
    this.removed = false;
    return { token: this.token, stationId: "s1", stationName: "Kitchen PC" };
  };
  api = (token: string) => {
    expect(token).toBe(this.token);
    return this;
  };
  override async jobs(state: string) {
    this.known();
    return { ...(await super.jobs(state)), minAppVersion: this.minAppVersion };
  }
  async setPrinter(p: PrinterInput) {
    this.known();
    if (this.refusePrinter) throw new ApiError(500, "Something went wrong");
    this.printer = p;
  }
  async test() {
    this.known();
    this.tests++;
    return { bytes: btoa(`test ${this.printer!.paperWidth}`) };
  }
}

/** Windows, as far as this app sees it. */
class FakeSpool implements Spool {
  /** `printer: text`, in order. */
  sent: string[] = [];
  cancelled: string[] = [];
  /** How each printer behaves; "done" unless told otherwise. */
  does: Record<string, JobState | "refused"> = {};
  /** How long handing a ticket over takes. */
  takes: () => Promise<void> = async () => {};
  atOnce = 0;
  most = 0;
  private jobs = new Map<string, string>();
  async printers() { return [{ name: "EPSON", isDefault: true }, { name: "BAR", isDefault: false }]; }
  async submit(printer: string, bytes: Uint8Array): Promise<Submission> {
    this.most = Math.max(this.most, ++this.atOnce);
    await this.takes();
    this.atOnce--;
    if (this.does[printer] === "refused") return { state: "refused", error: `The printer "${printer}" is not installed on this PC` };
    this.sent.push(`${printer}: ${String.fromCharCode(...bytes)}`);
    const ref = JSON.stringify({ printer, id: this.jobs.size });
    this.jobs.set(ref, printer);
    return { state: "queued", ref };
  }
  async check(ref: string) {
    if (this.cancelled.includes(ref)) return "removed" as const;
    return (this.does[this.jobs.get(ref)!] ?? "done") as JobState;
  }
  canCancel = true;
  async cancel(ref: string) { if (!this.canCancel) return false; this.cancelled.push(ref); return true; }
  close() {}
}

class MemoryStore implements Store {
  saved: Config = { stationName: null, printer: null, language: null, channel: null };
  secret: string | null = null;
  journal = new FakeStorage();
  async config() { return this.saved; }
  async saveConfig(c: Partial<Config>) { this.saved = { ...this.saved, ...c }; }
  async token() { return this.secret; }
  async saveToken(t: string | null) { this.secret = t; }
}

class App {
  clock = new FakeClock();
  realtime = new FakeRealtime();
  views: AppView[] = [];
  alerts: Alert[] = [];
  logs: string[] = [];
  c: Controller;
  constructor(public server = new Server(), public store = new MemoryStore(), public spool = new FakeSpool()) {
    this.c = createController(
      { server, store, spool, clock: this.clock, realtime: this.realtime, version: "0.1.0", log: (l) => this.logs.push(l) },
      (v) => this.views.push(v),
      (a) => this.alerts.push(a),
    );
  }
  get v() { return this.c.view(); }
  /** Lets fake time pass while something that needs it is under way. */
  async during<T>(p: Promise<T>, ms = 0): Promise<T> {
    p.catch(() => {});
    await this.clock.advance(ms);
    return p;
  }
  async running(printer = EPSON) {
    await this.during(this.c.start());
    await this.during(this.c.pair("ABCD2345"));
    await this.during(this.c.setPrinter(printer));
    await this.clock.advance(10);
    return this;
  }
  /** The app is closed and opened again. */
  async reopened() {
    await this.during(this.c.stop());
    const next = new App(this.server, this.store, this.spool);
    await next.during(next.c.start());
    await next.clock.advance(1_100);
    return next;
  }
}

describe("setting up", () => {
  it("goes from a code to a printer to printing what was waiting", async () => {
    const a = new App();
    a.server.fire("5");
    await a.during(a.c.start());
    expect(a.v).toMatchObject({ screen: "pair", stationName: null });
    await a.during(a.c.pair("ABCD2345"));
    expect(a.v).toMatchObject({ screen: "setup", stationName: "Kitchen PC" });
    expect(a.server.paired[0]).toMatchObject({ platform: "windows", appVersion: "0.1.0" });
    expect(await a.c.printers()).toContainEqual({ name: "EPSON", isDefault: true });
    expect(a.spool.sent).toEqual([]);
    await a.during(a.c.setPrinter(EPSON));
    await a.clock.advance(1_100);
    expect(a.v).toMatchObject({ screen: "running", status: "working", printer: EPSON });
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1"]);
    expect(a.v.recent).toMatchObject([{ eventId: "5", status: "printed" }]);
    expect(a.views.at(-1)).toEqual(a.v);
  });

  it("tells the shop it has no printer yet, while it has none", async () => {
    const a = new App();
    await a.during(a.c.start());
    await a.during(a.c.pair("ABCD2345"));
    await a.clock.advance(31_000);
    expect(new Set(a.server.states)).toEqual(new Set(["not-set"]));
    expect(a.server.states.length).toBeGreaterThan(1);
    a.server.removed = true;
    await a.clock.advance(31_000);
    expect(a.v.screen).toBe("pair");
  });

  it("shows the server's own words for a wrong code, and says when it is not reached", async () => {
    const a = new App();
    await a.during(a.c.start());
    await expect(a.during(a.c.pair("WRONG"))).rejects.toThrow("That code is not right, or it has expired.");
    a.server.offline = true;
    await expect(a.during(a.c.pair("ABCD2345"))).rejects.toMatchObject({ code: "offline" });
    expect(a.v.screen).toBe("pair");
  });

  it("pairs once, however often the button is pressed", async () => {
    const a = new App();
    await a.during(a.c.start());
    const presses = [a.c.pair("ABCD2345"), a.c.pair("ABCD2345")];
    await a.during(Promise.allSettled(presses));
    expect(a.server.paired).toHaveLength(1);
    expect(a.v.screen).toBe("setup");
  });

  it("saves a printer only once the server has it, or the paper width could disagree", async () => {
    const a = await new App().running();
    a.server.refusePrinter = true;
    await expect(a.during(a.c.setPrinter(BAR))).rejects.toThrow();
    expect(a.v.printer).toEqual(EPSON);
    expect(a.store.saved.printer).toEqual(EPSON);
  });

  it("refuses an address no printer could have", async () => {
    const a = await new App().running();
    const far: PrinterInput = { name: "Network", transport: "network", address: "10.0.0.5:99999", paperWidth: 80 };
    await expect(a.during(a.c.setPrinter(far))).rejects.toMatchObject({ code: "bad-port" });
    expect(a.server.printer).toEqual(EPSON);
  });
});

describe("after a restart", () => {
  it("is running again without a code, with the tickets it printed", async () => {
    const a = await new App().running();
    a.server.fire("5");
    await a.clock.advance(7_000);
    const b = await a.reopened();
    expect(b.v).toMatchObject({ screen: "running", stationName: "Kitchen PC", printer: EPSON });
    expect(b.v.recent).toMatchObject([{ eventId: "5", status: "printed" }]);
    expect(a.server.paired).toHaveLength(1);
  });

  it("does not sound an alert again for what failed before", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "removed";
    a.server.fire("5");
    await a.clock.advance(7_000);
    expect(a.alerts).toHaveLength(1);
    const b = await a.reopened();
    expect(b.v.recent).toMatchObject([{ eventId: "5", status: "failed" }]);
    expect(b.alerts).toEqual([]);
  });

  it("tries again when its record of tickets cannot be read just then", async () => {
    const a = await new App().running();
    a.server.fire("5");
    const read = a.store.journal.read;
    await a.during(a.c.stop());
    const b = new App(a.server, a.store, a.spool);
    b.store.journal.read = async () => { throw new Error("EBUSY: resource busy or locked"); };
    await b.during(b.c.start());
    await b.clock.advance(1_000);
    expect(b.v).toMatchObject({ screen: "running", status: "printer-problem" });
    b.store.journal.read = read;
    await b.clock.advance(15_000);
    expect(b.v.status).toBe("working");
    expect(b.spool.sent).toHaveLength(1);
  });

  it("asks for a code when its token is no longer readable", async () => {
    const a = await new App().running();
    a.store.secret = null;
    const b = await a.reopened();
    expect(b.v.screen).toBe("pair");
  });
});

describe("removed from the shop", () => {
  it("forgets everything and asks for a code", async () => {
    const a = await new App().running();
    a.server.fire("5");
    await a.clock.advance(7_000);
    a.server.removed = true;
    await a.clock.advance(6_000);
    expect(a.v).toMatchObject({ screen: "pair", status: "unpaired", stationName: null, printer: null, recent: [] });
    expect(a.store.secret).toBeNull();
    expect(a.store.saved.printer).toBeNull();
    expect(a.store.journal.text).toBe("");
    await a.during(a.c.pair("ABCD2345"));
    expect(a.v.screen).toBe("setup");
  });
});

describe("changing the printer", () => {
  it("takes a stuck ticket back from the old one and prints it on the new", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    a.server.fire("5");
    await a.clock.advance(30_000);
    expect(a.v.status).toBe("printer-problem");
    a.server.fire("6");
    await a.during(a.c.setPrinter(BAR));
    await a.clock.advance(10_000);
    // Out of the old queue first, so that it cannot come out of both.
    expect(a.spool.cancelled).toHaveLength(1);
    expect(a.server.said("5")).toContain("uncertain");
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1", "BAR: ticket 5 #2", "BAR: ticket 6 #1"]);
    expect(a.v.status).toBe("working");
  });

  it("lets a ticket that is only just printing finish on the old one", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    a.server.fire("5");
    await a.clock.advance(8_000);
    await a.during(a.c.setPrinter(BAR));
    await a.clock.advance(2_000);
    a.spool.does.EPSON = "done";
    await a.clock.advance(5_000);
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1"]);
    expect(a.spool.cancelled).toEqual([]);
  });

  it("prints it on the new one though Windows was slow to let go of it", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    a.spool.canCancel = false;
    a.server.fire("5");
    await a.clock.advance(30_000);
    await a.during(a.c.setPrinter(BAR));
    await a.clock.advance(3_000);
    // Gone in the end, and by our own hand: nobody took it out on purpose.
    a.spool.does.EPSON = "removed";
    await a.clock.advance(10_000);
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1", "BAR: ticket 5 #2"]);
  });

  it("does not hold up the kitchen for a ticket the old one will not give back", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    a.spool.canCancel = false;
    a.server.fire("5");
    await a.clock.advance(30_000);
    await a.during(a.c.setPrinter(BAR));
    a.server.fire("6");
    a.server.fire("7");
    await a.clock.advance(20_000);
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1", "BAR: ticket 6 #1", "BAR: ticket 7 #1"]);
    a.spool.does.EPSON = "done";
    await a.clock.advance(10_000);
    expect(a.server.said("5").at(-1)).toBe("printed");
  });

  it("prints at once on the new one what the old one refused", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "refused";
    a.server.fire("5");
    await a.clock.advance(60_000);
    expect(a.v).toMatchObject({ status: "printer-problem", detail: 'The printer "EPSON" is not installed on this PC' });
    await a.during(a.c.setPrinter(BAR));
    await a.clock.advance(1_100);
    expect(a.spool.sent).toHaveLength(1);
    expect(a.spool.sent[0]).toMatch(/^BAR: ticket 5/);
    expect(a.v.status).toBe("working");
  });
});

describe("a test print", () => {
  it("goes to the printer just chosen, and says that it came out", async () => {
    const a = await new App().running();
    await a.during(a.c.setPrinter(BAR));
    expect(await a.during(a.c.test(), 2_000)).toEqual({ state: "done" });
    expect(a.spool.sent).toEqual(["BAR: test 58"]);
  });

  it("is never sent at the same time as a ticket", async () => {
    const a = await new App().running();
    a.spool.takes = () => a.clock.sleep(3_000).done;
    a.server.fire("5");
    a.c.resumed();
    await a.clock.advance(1_000);
    expect(a.spool.atOnce).toBe(1);
    const t = a.c.test();
    await a.clock.advance(1_000);
    a.server.fire("6");
    await a.during(t, 10_000);
    await a.clock.advance(10_000);
    expect(a.spool.sent).toHaveLength(3);
    expect(a.spool.most).toBe(1);
  });

  it("does not leave itself behind in a printer that is off", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    expect(await a.during(a.c.test(), 15_000)).toMatchObject({ state: "refused" });
    expect(a.spool.cancelled).toHaveLength(1);
  });
});

describe("telling people", () => {
  it("says once that the printer stopped, and again only after it has worked", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "waiting";
    a.server.fire("5");
    await a.clock.advance(90_000);
    expect(a.alerts).toEqual([{ kind: "printer-stopped", detail: "The printer is not responding" }]);
    a.spool.does.EPSON = "done";
    await a.clock.advance(5_000);
    expect(a.v.status).toBe("working");
    a.spool.does.EPSON = "waiting";
    a.server.fire("6");
    await a.clock.advance(60_000);
    expect(a.alerts).toHaveLength(2);
  });

  it("says once for each ticket that does not print, however often it is tried", async () => {
    const a = await new App().running();
    a.spool.does.EPSON = "refused";
    a.server.fire("5");
    a.server.fire("6");
    await a.clock.advance(5 * 60_000);
    expect(a.alerts.map((x) => x.kind === "ticket-failed" && x.ticket.eventId)).toEqual(["5", "6"]);
  });

  it("lists what was missed and what failed for good, and prints it when asked", async () => {
    const a = await new App().running();
    a.server.fire("5");
    Object.assign(a.server.tickets.get("5")!, { status: "missed", missed: true });
    await a.clock.advance(6_000);
    expect(a.v.missed).toMatchObject([{ eventId: "5" }]);
    await a.during(a.c.printAgain("5"), 1_100);
    expect(a.spool.sent).toEqual(["EPSON: ticket 5 #1"]);
    expect(a.v.missed).toEqual([]);
  });

  it("says when its record of tickets was damaged, until told that is known", async () => {
    const a = await new App().running();
    a.store.journal.text = "{ half";
    const b = await a.reopened();
    expect(b.v.journalDamaged).toBe(true);
    b.c.dismissNotice();
    expect(b.v.journalDamaged).toBe(false);
  });

  it("goes on printing with a version the server calls too old", async () => {
    const a = await new App().running();
    expect(a.v.updateNeeded).toBe(false);
    a.server.minAppVersion = "0.10.0";
    a.server.fire("5");
    await a.clock.advance(7_000);
    expect(a.v.updateNeeded).toBe(true);
    expect(a.spool.sent).toHaveLength(1);
  });

  it("never writes the token down", async () => {
    const a = await new App().running();
    a.server.removed = true;
    await a.clock.advance(6_000);
    expect(JSON.stringify([a.logs, a.views, a.alerts])).not.toContain("good");
  });
});

describe("how long nothing has happened, which is all an update asks", () => {
  it("is never while a ticket is anywhere on its way", async () => {
    const a = await new App().running();
    const started = a.c.idleSince()!;
    expect(started).not.toBeNull();
    a.spool.does.EPSON = "waiting";
    a.server.fire("5");
    await a.clock.advance(10_000);
    expect(a.c.idleSince()).toBeNull();
    a.spool.does.EPSON = "done";
    await a.clock.advance(5_000);
    const ended = a.c.idleSince()!;
    expect(ended).toBeGreaterThan(started);
    await a.clock.advance(60_000);
    expect(a.c.idleSince()).toBe(ended);
    a.spool.does.EPSON = "refused";
    a.server.fire("6");
    await a.clock.advance(7_000);
    expect(a.c.idleSince()).toBeNull();
  });
});
