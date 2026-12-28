import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TokenService } from "../auth/token.service";
import { TestApi } from "./app.testutil";
import { Venue } from "./venue.testutil";

/** Bill pressed on the board, and paper out of the shop's printer. */
let v: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;
let pc: { id: string; token: string };

beforeAll(async () => {
  v = await Venue.create("Bill Cafe");
  kitchenId = await Venue.user(v.admin, "Bill Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchenId],
  );
  api = await TestApi.start();
  const tokens = api.app.get(TokenService, { strict: false });
  owner = (await tokens.issue(v.owner, "owner")).accessToken;
  kitchen = (await tokens.issue(kitchenId, "owner")).accessToken;
}, 20_000);
afterAll(async () => {
  await api.stop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await v.drop();
});
beforeEach(async () => {
  await v.admin.query("DELETE FROM orders WHERE business_id = $1", [v.biz]);
  await v.admin.query("DELETE FROM print_stations WHERE business_id = $1", [v.biz]);
  pc = await machine("Counter PC");
});

const device = (token: string, method: string, path: string, body?: unknown, headers = {}) =>
  api.call(method, `/print-agent/v1/${path}`, { token, body, headers });
/** Paired, with a printer, and heard from just now. */
async function machine(name: string) {
  const m = await v.machine(name);
  await device(m.token, "PUT", "printer", { name: "EPSON", transport: "windows", paperWidth: 80 });
  await device(m.token, "GET", "jobs");
  return m;
}
const print = async (orderId: string, token = owner) =>
  api.call("POST", `/businesses/${v.biz}/orders/${orderId}/bill/print`, { token });
const bills = async (m = pc) =>
  (await device(m.token, "GET", "jobs")).body.waiting.filter((j: { type: string }) => j.type === "bill");
const problems = async (token: string) =>
  (await api.call("GET", `/businesses/${v.biz}/print-problems`, { token })).body.problems.filter(
    (p: { type: string }) => p.type === "bill",
  );
const claim = async (eventId: string, m = pc) => {
  const r = await device(m.token, "POST", "claims", { eventId });
  expect(r.status).toBe(200);
  return { receiptId: r.body.receiptId as string, text: Buffer.from(r.body.bytes, "base64").toString("latin1") };
};
const choose = (m: { id: string }, token = owner) =>
  api.call("PUT", `/businesses/${v.biz}/stations/${m.id}/bills`, { token });

describe("printing a bill", () => {
  it("prints on the shop's one machine, with prices, and once", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 2 }], "T4");
    expect((await print(f.orderId)).body).toEqual({ sentTo: "Counter PC" });

    const [job] = await bills();
    expect(job).toMatchObject({ type: "bill", tableLabel: "T4", error: null });
    const c = await claim(job.eventId);
    expect(c.text).toContain("Bill Cafe");
    expect(c.text).toContain(`Bill #${job.kotNumber}`);
    expect(c.text).toMatch(/Naan +240\.00/);
    expect(c.text).toMatch(/TOTAL +\d+\.00/);

    await device(pc.token, "POST", `claims/${c.receiptId}/result`, { status: "printed" });
    expect(await bills()).toEqual([]);
    const r = await v.admin.query("SELECT job::text FROM print_receipts WHERE event_id = $1", [job.eventId]);
    expect(r.rows).toEqual([{ job: "bill" }]);
  });

  it("says what was ordered after the bill was first asked for", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    await print(f.orderId);
    await v.place(f.table, [{ name: "Naan", quantity: 2 }]);
    await print(f.orderId);
    expect((await claim((await bills()).at(-1).eventId)).text).toMatch(/Naan +360\.00/);
  });

  it("does not send it to a machine that cannot print it now", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    const no = { sentTo: null, why: "not-ready", machine: "Counter PC" };
    await device(pc.token, "GET", "jobs", undefined, { "x-printer-state": "not-responding" });
    expect((await print(f.orderId)).body).toEqual(no);

    await device(pc.token, "GET", "jobs", undefined, { "x-printer-state": "ready" });
    await v.admin.query("UPDATE print_stations SET last_seen_at = now() - interval '3 minutes' WHERE id = $1", [pc.id]);
    expect((await print(f.orderId)).body).toEqual(no);
    expect(await bills()).toEqual([]);

    await v.admin.query("UPDATE print_stations SET revoked_at = now() WHERE id = $1", [pc.id]);
    expect((await print(f.orderId)).body).toEqual({ sentTo: null, why: "no-printer" });
  });

  it("goes to the one chosen of several, and only there", async () => {
    const other = await machine("Kitchen PC");
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    expect((await print(f.orderId)).body).toEqual({ sentTo: null, why: "not-chosen" });

    expect((await choose(other)).status).toBe(204);
    expect((await choose(pc)).status).toBe(204);
    expect((await print(f.orderId)).body).toEqual({ sentTo: "Counter PC" });
    expect(await bills(other)).toEqual([]);
    const [job] = await bills();
    expect((await device(other.token, "POST", "claims", { eventId: job.eventId })).status).toBe(404);
  });

  it("warns the owner of one that did not come out, and sends it again there only", async () => {
    const other = await machine("Kitchen PC");
    await choose(pc);
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    await print(f.orderId);
    const [job] = await bills();
    await v.age(job.eventId, 2);
    expect(await problems(owner)).toMatchObject([
      { eventId: job.eventId, roundId: null, kotNumber: job.kotNumber, machines: [{ name: "Counter PC" }] },
    ]);
    expect(await problems(kitchen)).toEqual([]);

    const again = await api.call("POST", `/businesses/${v.biz}/print-requests`, { token: owner, body: { eventId: job.eventId } });
    expect(again).toMatchObject({ status: 200, body: { machines: 1 } });
    expect(await bills(other)).toEqual([]);

    await api.call("POST", `/businesses/${v.biz}/print-problems/${job.eventId}/dismiss`, { token: owner });
    await v.admin.query("DELETE FROM print_requests WHERE event_id = $1", [job.eventId]);
    expect(await problems(owner)).toEqual([]);
  });

  it("is the owner's to ask for, and to choose the machine of", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    expect((await print(f.orderId, kitchen)).status).toBe(404);
    expect((await choose(pc, kitchen)).status).toBe(404);
  });

  it("puts no price where the kitchen can read it", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    await print(f.orderId);
    const e = (await v.events(f.orderId)).find((x) => x.kind === "bill.print")!;
    expect(Object.keys((e.data as { bill: object }).bill).sort()).toEqual(["billNumber", "stationId", "tableLabel", "token"]);
  });
});
