import { beforeEach, describe, expect, it } from "vitest";
import { Rig } from "./fakes.testutil";
import { ApiError } from "./ports";

let r: Rig;
beforeEach(() => { r = new Rig(); });
const never = () => new Promise<never>(() => {});
const states = (text: string) => [...text.matchAll(/"state":"(\w+)"/g)].map((m) => m[1]);

describe("an ordinary evening", () => {
  it("prints each ticket once, oldest first, and says so", async () => {
    r.server.fire("1"); r.server.fire("2");
    await r.start();
    expect(r.printer.printed).toEqual(["ticket 1 #1", "ticket 2 #1"]);
    expect(r.server.said("1")).toEqual(["printed"]);
    expect(r.tickets.map((t) => `${t.eventId} ${t.status}`)).toEqual(["1 printing", "1 printed", "2 printing", "2 printed"]);
    expect(r.status).toBe("working");
    await r.run(600_000);
    expect(r.printer.submitted).toHaveLength(2);
  });

  it("asks every five seconds, or thirty when it will be told", async () => {
    r.server.realtime = { url: "u", anonKey: "k", topic: "business:x" };
    await r.start();
    const asked = async (ms: number) => { const n = r.server.states.length; await r.run(ms); return r.server.states.length - n; };
    expect(await asked(30_000)).toBe(6);
    r.realtime.up(true); await r.run(0);
    expect(await asked(60_000)).toBe(2);
    r.realtime.up(false); await r.run(0);
    expect(await asked(30_000)).toBe(6);
    expect(r.realtime.topics).toEqual(["business:x"]);
  });

  it("looks at once when told, even while printing", async () => {
    await r.start();
    r.server.fire("1"); r.agent.wake(); await r.run(0);
    expect(r.printer.printed).toHaveLength(1);

    let release = () => {};
    r.printer.before = () => new Promise((ok) => (release = ok));
    r.server.fire("2"); r.agent.wake(); await r.run(0);
    r.server.fire("3"); r.agent.wake();
    r.printer.before = async () => {};
    release(); await r.run(0);
    expect(r.printer.printed).toHaveLength(3);
  });

  it("has nothing to print when everything was cancelled", async () => {
    r.server.fire("1");
    r.server.claim = async () => { r.server.tickets.delete("1"); return { skipped: true }; };
    await r.start();
    expect(r.printer.submitted).toEqual([]);
    expect(r.tickets.at(-1)).toMatchObject({ eventId: "1", status: "cancelled" });
  });

  it("stops, and does nothing more", async () => {
    r.server.realtime = { url: "u", anonKey: "k", topic: "t" };
    await r.start(); await r.agent.stop();
    r.server.fire("1"); r.agent.wake(); await r.run(60_000);
    expect(r.printer.submitted).toEqual([]);
    expect(r.realtime.open).toBe(0);
  });
});

describe("when the server cannot be told", () => {
  it.each([500, "offline"] as const)("prints once and reports it later (%s)", async (how) => {
    r.server.fire("1");
    r.printer.before = async () => { r.server.fail = { report: how, ...(how === "offline" ? { jobs: how } : {}) }; };
    await r.start(); await r.run(60_000);
    expect(r.printer.submitted).toHaveLength(1);
    expect(r.server.said("1")).toEqual([]);
    expect(r.status).toBe("offline");
    r.server.fail = {}; await r.run(5_000);
    expect(r.server.said("1")).toEqual(["printed"]);
    expect(r.printer.submitted).toHaveLength(1);
    expect(r.status).toBe("working");
  });

  it("does not let one ticket the server chokes on hold up the rest", async () => {
    r.server.fire("1"); r.server.fire("2");
    const claim = r.server.claim.bind(r.server);
    r.server.claim = async (id) => { if (id === "1") r.server.fail.claim = 500; else delete r.server.fail.claim; return claim(id); };
    await r.start(); await r.run(1_000);
    expect(r.printer.printed).toEqual(["ticket 2 #1"]);
  });

  it("does not hammer a server that refuses a claim", async () => {
    r.server.fire("1"); r.server.fail.claim = 409;
    await r.start(); await r.run(10_000);
    expect(r.server.states.length).toBeLessThan(6);
    expect(r.printer.submitted).toEqual([]);
  });

  it("picks up a claim whose reply was lost", async () => {
    r.server.fire("1"); r.server.loseNextClaimReply = true;
    await r.start(); await r.run(5_000);
    expect(r.printer.printed).toEqual(["ticket 1 #1"]);
  });
});

describe("when the power goes", () => {
  it("before the ticket was sent: prints it", async () => {
    r.server.fire("1"); r.server.loseNextClaimReply = true;
    await r.start();
    expect(states(r.storage.text!)).toEqual(["claimed"]);
    await r.restart();
    expect(r.printer.printed).toEqual(["ticket 1 #1"]);
    expect(r.server.said("1")).toEqual(["printed"]);
  });

  it("while it was being sent: says it may have printed, then prints a marked copy", async () => {
    r.server.fire("1");
    r.printer.before = never;
    await r.start();
    expect(states(r.storage.text!)).toEqual(["sending"]);
    expect(r.printer.submitted).toHaveLength(1);
    await r.restart();
    expect(r.server.said("1")).toEqual(["uncertain", "printed"]);
    expect(r.printer.printed).toEqual(["ticket 1 #2"]);
  });

  it("after it printed: only says so", async () => {
    r.server.fire("1"); r.server.fail = { report: "offline" };
    await r.start();
    expect(states(r.storage.text!)).toEqual(["printed"]);
    await r.restart();
    expect(r.server.said("1")).toEqual(["printed"]);
    expect(r.printer.submitted).toHaveLength(1);
  });

  it("while it was in the system's queue: asks the queue, not the printer", async () => {
    r.server.fire("1"); r.printer.next = [{ state: "queued", ref: "job 9" }];
    await r.start();
    r.printer.queue = "done";
    await r.restart(); await r.run(1_000);
    expect(r.server.said("1")).toEqual(["printed"]);
    expect(r.printer.submitted).toHaveLength(1);
  });

  it.each(['{"v":1,"entr', "null", "[]"])("and takes the record with it: a ticket it held may have printed (%s)", async (disk) => {
    r.server.fire("1"); r.printer.before = never;
    await r.start();
    const after = new Rig(r.server, disk);
    await after.start();
    expect(after.server.said("1")).toEqual(["uncertain", "printed"]);
    expect(after.printer.printed).toEqual(["ticket 1 #2"]);
    expect(after.notices).toEqual(["journal-damaged"]);
  });
});

describe("a claim left over from a long outage", () => {
  beforeEach(async () => {
    r.server.fire("1"); r.server.loseNextClaimReply = true;
    r.server.claim = ((claim) => async (id: string) => {
      try { return await claim(id); } catch (e) { r.server.fail = { jobs: "offline" }; throw e; }
    })(r.server.claim.bind(r.server));
    await r.start();
    expect(r.server.tickets.get("1")!.status).toBe("held");
  });

  it("is given back, not printed", async () => {
    r.server.now = "2026-12-23T12:31:00.000Z"; r.server.tickets.get("1")!.missed = true;
    r.server.fail = {}; await r.run(5_000);
    expect(r.server.said("1")).toEqual(["failed"]);
    await r.run(120_000);
    expect(r.printer.submitted).toEqual([]);
    expect(r.status).toBe("working");
  });

  it("still prints if somebody asked for it", async () => {
    r.server.now = "2026-12-23T12:31:00.000Z";
    r.server.fail = {}; await r.run(5_000);
    expect(r.printer.printed).toEqual(["ticket 1 #2"]);
  });

  it("prints when it was a short one", async () => {
    r.server.now = "2026-12-23T12:29:00.000Z";
    r.server.fail = {}; await r.run(5_000);
    expect(r.printer.printed).toEqual(["ticket 1 #1"]);
  });
});

it("says why the server will not hand a ticket over, until it does", async () => {
  r.server.fire("1");
  const claim = r.server.claim.bind(r.server);
  r.server.claim = async () => { throw new ApiError(409, "Choose a printer first"); };
  await r.start(); await r.run(5_000);
  expect(r.statuses.at(-1)).toEqual({ s: "printer-problem", detail: "Choose a printer first" });
  r.server.claim = claim; await r.run(60_000);
  expect(r.printer.printed).toHaveLength(1);
  expect(r.status).toBe("working");
});

it("retries on time when the PC's clock is set back", async () => {
  r.server.fire("1");
  r.printer.next = [{ state: "refused", error: "off" }];
  await r.start();
  r.clock.setBy = -3_600_000;
  await r.run(10_000);
  expect(r.printer.submitted).toHaveLength(2);
});

it("announces a damaged record once, and apart from the status", async () => {
  r.storage.text = "null";
  await r.start(); await r.run(60_000);
  expect(r.notices).toEqual(["journal-damaged"]);
  expect(r.statuses.every((x) => !x.detail)).toBe(true);
});

it("does not lose a ticket to a screen that throws", async () => {
  r.server.fire("1");
  r.onTicket = () => { throw new Error("window is gone"); };
  await r.start(); await r.run(60_000);
  expect(r.printer.submitted).toHaveLength(1);
  expect(r.server.said("1")).toEqual(["printed"]);
});

it("starts with a full disk, and still does not print twice", async () => {
  r.server.fire("1"); r.printer.before = never;
  await r.start();
  const after = new Rig(r.server, r.storage.text);
  after.storage.broken = true;
  await after.start(); await after.run(60_000);
  expect(after.server.said("1")).toEqual(["uncertain"]);
  expect(after.printer.submitted).toEqual([]);
});

describe("when the printer fails", () => {
  it("tries again after 10, 30, 60 and 60 seconds, and lets others by", async () => {
    r.server.fire("1");
    const off = { state: "refused", error: "Printer is off" } as const;
    r.printer.next = [off];
    await r.start();
    expect(r.status).toBe("printer-problem");
    expect(r.server.reports[0]!.result).toEqual({ status: "failed", error: "Printer is off", retryable: true });
    r.server.fire("2"); await r.run(5_000);
    expect(r.printer.printed).toEqual(["ticket 2 #1"]);
    expect(r.status).toBe("working");

    const tries = () => r.printer.submitted.filter((t) => t.startsWith("ticket 1 ")).length;
    r.printer.next = [off, off, off, off];
    await r.run(4_999); expect(tries()).toBe(1);
    await r.run(1); expect(tries()).toBe(2);
    await r.run(29_999); expect(tries()).toBe(2);
    await r.run(1); expect(tries()).toBe(3);
    await r.run(60_000); expect(tries()).toBe(4);
    await r.run(60_000); expect(tries()).toBe(5);
    expect(r.server.states).toContain("not-responding");
  });

  it("says a ticket cut off midway may have printed, and does not rush out a second", async () => {
    r.server.fire("1"); r.printer.next = [{ state: "uncertain", error: "Connection lost" }];
    await r.start(); await r.run(9_000);
    expect(r.server.said("1")).toEqual(["uncertain"]);
    expect(r.printer.submitted).toHaveLength(1);
    await r.run(1_000);
    expect(r.printer.printed).toEqual(["ticket 1 #2"]);
  });

  it("treats a printer that throws as one that may have printed", async () => {
    r.server.fire("1");
    r.printer.before = async () => { r.printer.before = async () => {}; throw new Error("driver crashed"); };
    await r.start();
    expect(r.server.reports[0]!.result).toMatchObject({ status: "uncertain", error: "driver crashed" });
  });

  it("prints straight away when somebody asks, whatever it was waiting for", async () => {
    r.server.fire("1"); r.printer.next = [{ state: "refused", error: "off" }];
    await r.start();
    await r.agent.printAgain("1"); await r.run(0);
    expect(r.printer.printed).toEqual(["ticket 1 #2"]);
  });

  it("prints on the next look when somebody asks at the board, not when its own wait is over", async () => {
    r.printer.next = Array.from({ length: 5 }, () => ({ state: "refused" as const, error: "off" }));
    r.server.fire("1");
    await r.start(); await r.run(170_000);
    const before = r.printer.submitted.length;
    await r.server.printAgain("1"); await r.run(5_000);
    expect(r.printer.submitted).toHaveLength(before + 1);
    await r.run(5_000);
    expect(r.printer.submitted).toHaveLength(before + 1);
  });

  it("does not hammer the server when what was asked for is refused", async () => {
    r.server.fire("1"); await r.server.printAgain("1");
    let tries = 0;
    r.server.claim = async () => { tries++; throw new ApiError(409, "Choose a printer first"); };
    await r.start(); await r.run(60_000);
    expect(tries).toBeLessThanOrEqual(4);
  });

  it("sends nothing it could not write down first", async () => {
    r.server.fire("1"); r.storage.broken = true;
    await r.start(); await r.run(20_000);
    expect(r.printer.submitted).toEqual([]);
    expect(r.statuses.at(-1)).toEqual({ s: "printer-problem", detail: "disk full" });
    r.storage.broken = false; await r.run(60_000);
    expect(r.printer.printed).toHaveLength(1);
  });
});

describe("a ticket stuck in the system's queue", () => {
  beforeEach(async () => {
    r.server.fire("1"); r.server.fire("2");
    r.printer.next = [{ state: "queued", ref: "job 9" }];
    await r.start();
  });

  it("that nobody was watching when it went is uncertain, never printed", async () => {
    r.printer.queue = "unknown";
    await r.run(1_000);
    expect(r.server.said("1")).toEqual(["uncertain"]);
    await r.run(10_000);
    expect(r.server.claims.filter((c) => c === "1")).toHaveLength(2);
  });

  it("is stuck after twenty seconds whatever is done to the PC's clock", async () => {
    r.clock.setBy = -3_600_000;
    await r.run(21_000);
    expect(r.server.said("1")).toEqual(["queued"]);
  });

  it("is given twenty seconds before anybody is told", async () => {
    await r.run(19_000);
    expect(r.server.said("1")).toEqual([]);
    expect(r.status).not.toBe("printer-problem");
    await r.run(1_000);
    expect(r.server.said("1")).toEqual(["queued"]);
    expect(r.status).toBe("printer-problem");
    await r.run(600_000);
    expect(r.server.said("1")).toEqual(["queued"]);
    // Nothing piles up behind it to burst out later.
    expect(r.server.claims).toEqual(["1"]);
    expect(r.printer.submitted).toHaveLength(1);
  });

  it("is still a problem after the app is restarted, which is what people try", async () => {
    await r.run(30_000);
    r.statuses = [];
    await r.restart(); await r.run(60_000);
    expect(r.status).toBe("printer-problem");
    expect(r.server.states.at(-1)).toBe("not-responding");
    expect(r.server.said("1")).toEqual(["queued"]);
  });

  it.each(["reached", "offline"])("is looked at every second, however long it is stuck (server %s)", async (how) => {
    await r.run(30_000);
    if (how === "offline") r.server.fail = { jobs: "offline" };
    let looks = 0;
    const check = r.printer.check.bind(r.printer);
    r.printer.check = async () => { looks++; return check(); };
    const asked = r.server.states.length;
    await r.run(20_000);
    expect(looks).toBeGreaterThanOrEqual(19);
    expect(r.server.states.length - asked).toBeLessThanOrEqual(5);
  });

  it("lets the rest through once it prints", async () => {
    await r.run(60_000);
    r.printer.queue = "done"; await r.run(5_000);
    expect(r.server.said("1")).toEqual(["queued", "printed"]);
    expect(r.printer.printed).toEqual(["ticket 2 #1"]);
    expect(r.status).toBe("working");
  });

  it("is not printed again by itself if a person removed it", async () => {
    r.printer.queue = "removed"; await r.run(1_000);
    expect(r.server.reports[0]!.result).toMatchObject({ status: "failed", retryable: false });
    await r.run(120_000);
    expect(r.printer.printed).toEqual(["ticket 2 #1"]);
  });

  it("is taken out after thirty minutes", async () => {
    r.server.tickets.get("1")!.missed = true;
    await r.run(29 * 60_000);
    expect(r.printer.cancels).toEqual([]);
    await r.run(60_000);
    expect(r.printer.cancels).toEqual(["job 9"]);
    expect(r.server.said("1")).toEqual(["queued", "uncertain"]);
    expect(r.printer.printed).toEqual(["ticket 2 #1"]);
  });

  it("is taken out before another copy is sent, when somebody asks", async () => {
    await r.run(30_000);
    await r.agent.printAgain("1"); await r.run(0);
    expect(r.printer.cancels).toEqual(["job 9"]);
    await r.run(10_000);
    expect(r.printer.printed.sort()).toEqual(["ticket 1 #2", "ticket 2 #1"]);
  });

  it("gets no second copy if it cannot be taken out", async () => {
    r.printer.canCancel = false;
    await r.run(30_000);
    await r.agent.printAgain("1"); await r.run(31 * 60_000);
    expect(r.printer.cancels.length).toBeGreaterThan(0);
    expect(r.server.said("1")).toEqual(["queued"]);
    expect(r.printer.submitted).toHaveLength(1);
  });
});

it.each([401, 410])("forgets everything and stops when it was removed (%s)", async (status) => {
  r.server.fire("1"); await r.start();
  r.server.fail.jobs = status; await r.run(5_000);
  expect(r.status).toBe("unpaired");
  expect(r.storage.text).toBe("");
  r.server.fail = {}; r.server.fire("2"); r.agent.wake(); await r.run(60_000);
  expect(r.printer.submitted).toHaveLength(1);
});

it("remembers the last fifty tickets for the screen", async () => {
  for (let n = 1; n <= 60; n++) r.server.fire(String(n));
  await r.start();
  r.tickets = [];
  await r.restart();
  expect(r.tickets.map((t) => t.eventId)).toEqual(Array.from({ length: 50 }, (_, n) => String(n + 11)));
});

it("repeats past tickets to be shown, and marks them as past", async () => {
  const r = new Rig();
  r.server.fire("5");
  await r.start();
  expect(r.past).toEqual([]);
  await r.restart();
  expect(r.past).toEqual(["5"]);
});
