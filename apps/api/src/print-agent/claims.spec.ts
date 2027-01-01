import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JobsResponse } from "@menu/shared";
import { TestApi } from "./app.testutil";
import { Venue } from "./venue.testutil";

let v: Venue;
let api: TestApi;
let pc: { id: string; token: string };

beforeAll(async () => {
  v = await Venue.create("Claims");
  api = await TestApi.start();
}, 20_000);
afterAll(async () => { await api.stop(); await v.drop(); });
beforeEach(async () => {
  await v.admin.query("DELETE FROM orders WHERE business_id = $1", [v.biz]);
  pc = await v.machine();
  await usePrinter();
});

const call = (method: string, path: string, body?: unknown, token = pc.token) =>
  api.call(method, `/print-agent/v1/${path}`, { token, body });
const usePrinter = (paperWidth = 80) =>
  call("PUT", "printer", { name: "EPSON TM-T82", transport: "windows", paperWidth });
const jobs = async (): Promise<JobsResponse> => (await call("GET", "jobs")).body;
const waiting = async () => (await jobs()).waiting.map((j) => j.eventId);
const again = (eventId: string) => call("POST", "print-again", { eventId });
const report = (id: string, status: string, more: object = {}) => call("POST", `claims/${id}/result`, { status, ...more });

/** A claim, and what its paper says. */
async function claim(eventId: string) {
  const r = await call("POST", "claims", { eventId });
  const bytes = Buffer.from(r.body.bytes ?? "", "base64");
  return { ...r, id: r.body.receiptId as string, bytes, text: bytes.toString("latin1") };
}
/** Claims it, and says how that went. */
async function attempt(eventId: string, status: string, more: object = {}) {
  const c = await claim(eventId);
  expect(c.status).toBe(200);
  expect((await report(c.id, status, more)).status).toBe(204);
  return c;
}
const REPRINT = "*** REPRINT ***";
const DUPLICATE = "*** MAY BE A DUPLICATE - CHECK ***";
const CANCELLED = "*** CANCELLED ***";
const naan = (quantity = 2) => v.fire([{ name: "Naan", quantity }]);

describe("claiming a ticket", () => {
  it("gives finished bytes, numbered from one", async () => {
    const c = await claim((await naan()).kot);
    expect(c.body).toMatchObject({ receiptId: expect.stringMatching(/^\d+$/), attempt: 1 });
    expect(c.text).toContain("Naan");
    expect(c.text).not.toContain("***");
  });

  it("calls the next copy what the earlier ones make it", async () => {
    const { kot } = await naan();
    await attempt(kot, "failed", { error: "Printer is off" });
    const second = await attempt(kot, "uncertain");
    expect(second.body.attempt).toBe(2);
    expect(second.text).not.toContain("***");
    const third = await attempt(kot, "printed");
    expect(third.text).toContain(DUPLICATE);
    await again(kot);
    const fourth = await claim(kot);
    expect(fourth.text).toContain(REPRINT);
    expect(fourth.text).not.toContain(DUPLICATE);
    const labels = await v.admin.query("SELECT label FROM print_receipts WHERE event_id = $1 ORDER BY attempt", [kot]);
    expect(labels.rows.map((r) => r.label)).toEqual(["none", "none", "duplicate", "reprint"]);
  });

  it("gives the same receipt and bytes until it hears what came of it", async () => {
    const { kot } = await naan();
    const [a, b] = await Promise.all([claim(kot), claim(kot)]);
    expect(b!.body).toEqual(a!.body);
    await report(a!.id, "queued");
    expect((await claim(kot)).body).toEqual(a!.body);
    const n = await v.admin.query("SELECT count(*)::int AS n FROM print_receipts WHERE event_id = $1", [kot]);
    expect(n.rows[0].n).toBe(1);
  });

  it("refuses what is not waiting", async () => {
    const { kot } = await naan();
    await attempt(kot, "printed");
    expect((await claim(kot)).status).toBe(409);
    const old = await naan();
    await v.age(old.kot, 45);
    expect((await claim(old.kot)).status).toBe(409);
    expect((await claim("999999999999")).status).toBe(404);
    expect((await claim("nonsense")).status).toBe(400);
  });

  it("refuses another venue's ticket, even of the same owner", async () => {
    const second = await Venue.create("Claims second venue", v);
    try {
      expect((await claim((await second.fire([{ name: "Naan", quantity: 1 }])).kot)).status).toBe(404);
    } finally { await second.drop(); }
  });

  it("needs a printer to have been chosen", async () => {
    const bare = await v.machine("No printer");
    const r = await call("POST", "claims", { eventId: (await naan()).kot }, bare.token);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe("Choose a printer first");
  });

  it("prints at the width the printer has now", async () => {
    const { kot } = await naan();
    const widest = (t: string) => Math.max(...(t.match(/-+/g) ?? [""]).map((m) => m.length));
    expect(widest((await attempt(kot, "failed")).text)).toBe(48);
    await usePrinter(58);
    expect(widest((await claim(kot)).text)).toBe(32);
  });

  it("prints in the format the shop has chosen, and an unknown one as classic", async () => {
    const { kot } = await naan();
    const classic = (await attempt(kot, "failed")).text;
    const choose = (f: string) => v.admin.query("UPDATE businesses SET kot_format = $2 WHERE id = $1", [v.biz, f]);
    try {
      await choose("ticket");
      const drawn = (await attempt(kot, "failed")).bytes;
      expect(drawn.includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
      expect(drawn.toString("latin1")).not.toContain("Naan");
      await choose("from the future");
      expect((await claim(kot)).text).toBe(classic);
    } finally {
      await choose("classic");
    }
  });

  it("draws a hindi name as dots", async () => {
    const plain = (await claim((await naan()).kot)).bytes;
    const hindi = (await claim((await v.fire([{ name: "पनीर टिक्का", quantity: 2 }])).kot)).bytes;
    const image = Buffer.from([0x1d, 0x76, 0x30]);
    expect(plain.includes(image)).toBe(false);
    expect(hindi.includes(image)).toBe(true);
    expect(hindi.toString("latin1")).not.toContain("not printable");
  });
});

describe("cancellations", () => {
  const status = async (event: string) =>
    (await v.admin.query("SELECT status::text FROM print_receipts WHERE event_id = $1 AND station_id = $2 ORDER BY attempt", [event, pc.id])).rows.map((r) => r.status);

  it("go on the KOT if it has not printed", async () => {
    const f = await naan(3);
    const slip = await v.take(f, "Naan", 1);
    const { text } = await attempt(f.kot, "printed");
    expect(text).toMatch(/2 +x? *Naan/);
    expect(text.indexOf(CANCELLED)).toBeGreaterThan(text.indexOf("Naan"));
    expect(text.slice(text.indexOf(CANCELLED))).toMatch(/1 +x? *Naan/);
    expect(await status(slip)).toEqual(["skipped"]);
    expect(await waiting()).toEqual([]);
  });

  it("are not taken off a second time by a KOT that was sent after them", async () => {
    const f = await naan(3);
    await attempt(f.kot, "printed");
    const slip = await v.take(f, "Naan", 1);
    await attempt(slip, "printed");
    await v.admin.query("BEGIN");
    await v.admin.query("SELECT set_config('app.current_user_id', $1, true)", [v.owner]);
    await v.admin.query("SELECT fire_round_ticket($1, $2)", [v.biz, f.round.id]);
    await v.admin.query("COMMIT");
    const updated = (await v.events(f.orderId)).at(-1)!.id;
    expect(await waiting()).toEqual([updated]);
    const { text } = await attempt(updated, "printed");
    expect(text).toContain("*** UPDATED KOT ***");
    expect(text).toMatch(/2 +x? *Naan/);
    expect(text).not.toContain(CANCELLED);
  });

  it("still show if that claim's reply was lost", async () => {
    const f = await naan(3);
    await v.take(f, "Naan", 1);
    const first = await claim(f.kot);
    expect((await claim(f.kot)).body).toEqual(first.body);
  });

  it("print alone if it has, and stay on a reprint", async () => {
    const f = await naan(3);
    await attempt(f.kot, "printed");
    const slip = await v.take(f, "Naan", 1);
    expect(await waiting()).toEqual([slip]);
    expect((await attempt(slip, "printed")).text).toContain(CANCELLED);
    await again(f.kot);
    const { text } = await claim(f.kot);
    expect(text).toContain(REPRINT);
    expect(text).toContain(CANCELLED);
    expect(await status(slip)).toEqual(["printed"]);
  });

  it("still print alone when a reprint gets there first", async () => {
    const f = await naan(3);
    await attempt(f.kot, "printed");
    const slip = await v.take(f, "Naan", 1);
    await again(f.kot);
    await attempt(f.kot, "printed");
    expect(await waiting()).toEqual([slip]);
  });

  it("of everything print nothing, even when asked to", async () => {
    const f = await naan(2);
    const slip = await v.take(f, "Naan", 2);
    await again(f.kot);
    const r = await claim(f.kot);
    expect(r.body).toEqual({ skipped: true });
    expect([await status(f.kot), await status(slip)]).toEqual([["skipped"], ["skipped"]]);
    expect(await jobs()).toMatchObject({ waiting: [], missed: [], failed: [], unreported: [] });
  });
});

describe("saying what came of it", () => {
  it("takes the same answer twice, and never changes a final one", async () => {
    const c = await claim((await naan()).kot);
    for (const s of ["queued", "queued", "printed", "printed"]) expect((await report(c.id, s)).status).toBe(204);
    expect((await report(c.id, "failed")).status).toBe(409);
    expect((await report(c.id, "queued")).status).toBe(409);
    const r = await v.admin.query("SELECT status::text, printed_at IS NOT NULL AS at FROM print_receipts WHERE id = $1", [c.id]);
    expect(r.rows[0]).toEqual({ status: "printed", at: true });
  });

  it.each(["printed", "failed", "uncertain"])("lets a queued ticket turn out %s", async (s) => {
    const c = await claim((await naan()).kot);
    await report(c.id, "queued");
    expect((await report(c.id, s)).status).toBe(204);
  });

  it("is only for the machine that claimed it", async () => {
    const c = await claim((await naan()).kot);
    const other = await v.machine("Bar PC");
    expect((await call("POST", `claims/${c.id}/result`, { status: "printed" }, other.token)).status).toBe(404);
    expect((await report("nonsense", "printed")).status).toBe(404);
  });

  it("shows the owner what is wrong with the printer until something prints", async () => {
    const { kot } = await naan();
    const said = async () => (await v.admin.query("SELECT printer_error FROM print_stations WHERE id = $1", [pc.id])).rows[0].printer_error;
    await attempt(kot, "failed", { error: "Printer is off" });
    expect(await said()).toBe("Printer is off");
    expect((await jobs()).waiting[0]!.error).toBe("Printer is off");
    await attempt(kot, "printed");
    expect(await said()).toBeNull();
  });
});

describe("print again", () => {
  it("prints one more however often it is pressed", async () => {
    const { kot } = await naan();
    await attempt(kot, "printed");
    for (let n = 0; n < 5; n++) expect((await again(kot)).status).toBe(204);
    expect(await waiting()).toEqual([kot]);
    await attempt(kot, "printed");
    expect(await waiting()).toEqual([]);
  });

  it("outlasts a failure that may pass", async () => {
    const { kot } = await naan();
    await v.age(kot, 45);
    await again(kot);
    await attempt(kot, "failed");
    expect(await waiting()).toEqual([kot]);
  });

  it.each([["uncertain", {}, "missed"], ["failed", { retryable: false }, "failed"]] as const)(
    "does not go on for ever after %s", async (s, more, list) => {
      const { kot } = await naan();
      await v.age(kot, 45);
      await again(kot);
      await attempt(kot, s, more);
      const r = await jobs();
      expect(r.waiting).toEqual([]);
      expect(r[list].map((j) => j.eventId)).toEqual([kot]);
    });

  it("still counts when pressed over a ticket stuck in the queue", async () => {
    const { kot } = await naan();
    const c = await claim(kot);
    await report(c.id, "queued");
    await v.age(kot, 45);
    await again(kot);
    await report(c.id, "uncertain", { error: "Removed from a stuck queue" });
    expect(await waiting()).toEqual([kot]);
    expect((await claim(kot)).text).toContain(DUPLICATE);
  });

  it("tells the machine holding a ticket only of a press since it took it", async () => {
    const { kot } = await naan();
    await again(kot);
    const c = await claim(kot);
    await report(c.id, "queued");
    expect((await jobs()).unreported).toMatchObject([{ eventId: kot, askedAgain: false }]);
    // The same request, still open, pressed anew.
    await again(kot);
    expect((await jobs()).unreported).toMatchObject([{ eventId: kot, askedAgain: true }]);
  });

  it("from yesterday is not answered today, and a ticket from yesterday says so", async () => {
    const { kot } = await naan();
    await v.admin.query("UPDATE print_stations SET created_at = now() - interval '3 days' WHERE id = $1", [pc.id]);
    await v.age(kot, 25 * 60);
    // As it was frozen when it fired.
    await v.admin.query(`UPDATE order_events SET data = jsonb_set(data, '{kot,at}', to_jsonb(to_char((now() - interval '25 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) WHERE id = $1`, [kot]);
    await again(kot);
    const day = new Date(Date.now() - 25 * 3_600_000).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
    const c = await claim(kot);
    expect(c.text).toContain(day);
    await report(c.id, "failed");
    await v.admin.query("UPDATE print_requests SET created_at = now() - interval '31 minutes' WHERE event_id = $1", [kot]);
    const r = await jobs();
    expect(r.waiting).toEqual([]);
    expect(r.missed.map((j) => j.eventId)).toEqual([kot]);
  });

  it("is refused for something that is not a ticket", async () => {
    expect((await again("999999999999")).status).toBe(404);
  });
});

describe("the printer", () => {
  it("can be changed, and prints a test", async () => {
    expect((await call("PUT", "printer", { name: "Kitchen", transport: "network", address: "192.168.1.50:9100", paperWidth: 58 })).status).toBe(204);
    const out = await v.admin.query("SELECT job::text, device_label, device_key, transport::text, paper_width FROM station_outputs WHERE station_id = $1", [pc.id]);
    expect(out.rows).toEqual([{ job: "kitchen", device_label: "Kitchen", device_key: "192.168.1.50:9100", transport: "network", paper_width: 58 }]);
    const t = await call("POST", "test");
    const text = Buffer.from(t.body.bytes, "base64").toString("latin1");
    expect(text).toContain("58mm");
    expect(text).toContain("Claims");
    expect(text).toContain("Kitchen PC");
  });

  it("needs an address on a network, and paper of a width we print", async () => {
    expect((await call("PUT", "printer", { name: "K", transport: "network", paperWidth: 80 })).status).toBe(400);
    expect((await call("PUT", "printer", { name: "K", transport: "windows", paperWidth: 72 })).status).toBe(400);
  });
});
