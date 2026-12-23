import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrintProblem, PrintProblemsResponse } from "@menu/shared";
import { TokenService } from "../auth/token.service";
import { TestApi } from "./app.testutil";
import { Venue } from "./venue.testutil";

/** What the board is told about tickets that did not print. */
let v: Venue;
let second: Venue;
let stranger: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;
let pc: { id: string; token: string };

beforeAll(async () => {
  v = await Venue.create("Problems");
  second = await Venue.create("Problems, other branch", v);
  stranger = await Venue.create("Problems, stranger");
  kitchenId = await Venue.user(v.admin, "Problems Kitchen");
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
  await stranger.drop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await second.drop();
  await v.drop();
});
beforeEach(async () => {
  await v.admin.query("DELETE FROM orders WHERE business_id = $1", [v.biz]);
  await v.admin.query("DELETE FROM print_stations WHERE business_id = $1", [v.biz]);
  pc = await machine("Kitchen PC");
});

const device = (token: string, method: string, path: string, body?: unknown) =>
  api.call(method, `/print-agent/v1/${path}`, { token, body });
async function machine(name: string) {
  const m = await v.machine(name);
  await device(m.token, "PUT", "printer", { name: "EPSON", transport: "windows", paperWidth: 80 });
  return m;
}
const look = async (token = owner, biz = v.biz) => {
  const r = await api.call("GET", `/businesses/${biz}/print-problems`, { token });
  expect(r.status).toBe(200);
  return r.body as PrintProblemsResponse;
};
const problems = async (token = owner): Promise<PrintProblem[]> => (await look(token)).problems;
const ids = async (token = owner) => (await problems(token)).map((p) => p.eventId);
const ask = (body: object, token = owner, biz = v.biz) =>
  api.call("POST", `/businesses/${biz}/print-requests`, { token, body });
const dismiss = (id: string, token = owner, biz = v.biz) =>
  api.call("POST", `/businesses/${biz}/print-problems/${id}/dismiss`, { token });
const ago = (eventId: string, seconds: number) =>
  v.admin.query("UPDATE order_events SET at = now() - make_interval(secs => $2) WHERE id = $1", [eventId, seconds]);
async function prints(m: { token: string }, eventId: string, status = "printed", more: object = {}) {
  const c = await device(m.token, "POST", "claims", { eventId });
  expect(c.status).toBe(200);
  await device(m.token, "POST", `claims/${c.body.receiptId}/result`, { status, ...more });
}
const requests = async () =>
  (await v.admin.query(`SELECT station_id AS s, event_id::text AS e FROM print_requests WHERE business_id = $1 AND fulfilled_at IS NULL`, [v.biz])).rows;
const naan = (label = "7") => v.fire([{ name: "Naan", quantity: 2 }], label);

describe("a ticket that did not print", () => {
  it("is a problem from a minute on, and names its machine", async () => {
    const f = await naan("T4");
    await ago(f.kot, 55);
    expect(await problems()).toEqual([]);
    await ago(f.kot, 61);
    expect(await look()).toEqual({
      machines: 1,
      problems: [{
        eventId: f.kot, type: "kot", at: expect.any(String), orderId: f.orderId, roundId: f.round.id,
        tableLabel: "T4", token: expect.any(Number), kotNumber: f.round.kotNumber,
        machines: [{ id: pc.id, name: "Kitchen PC", error: null, asked: false }],
      }],
    });
    await prints(pc, f.kot);
    expect(await problems()).toEqual([]);
  });

  it("says why, and is still one while a machine holds it or has given up", async () => {
    const f = await naan();
    await ago(f.kot, 61);
    await prints(pc, f.kot, "queued", { error: "The printer is not responding" });
    expect((await problems())[0]!.machines[0]).toMatchObject({ error: "The printer is not responding" });
  });

  it("names only the machine that did not print, and asks only that one", async () => {
    const bar = await machine("Bar PC");
    const f = await naan();
    await prints(pc, f.kot);
    await ago(f.kot, 61);
    expect((await problems())[0]!.machines.map((m) => m.name)).toEqual(["Bar PC"]);
    expect((await ask({ eventId: f.kot })).body).toEqual({ machines: 1 });
    expect(await requests()).toEqual([{ s: bar.id, e: f.kot }]);
    expect((await problems())[0]!.machines[0]!.asked).toBe(true);
  });

  it("stays in sight when it is a cancellation on an order that is gone", async () => {
    const f = await naan();
    await prints(pc, f.kot);
    await v.cancel(f.table, null);
    const slip = (await v.events(f.orderId)).filter((e) => (e.data as { void?: unknown })?.void).at(-1)!.id;
    await ago(slip, 61);
    expect(await problems()).toMatchObject([{ eventId: slip, type: "void", orderId: f.orderId }]);
  });

  it("speaks for its cancellations while it has not printed", async () => {
    const f = await naan();
    const slip = await v.take(f, "Naan", 1);
    await ago(f.kot, 61); await ago(slip, 61);
    expect(await ids()).toEqual([f.kot]);
  });

  it("is forgotten after a shift, and none of a machine's business before it came or after it went", async () => {
    const f = await naan();
    await v.age(f.kot, 16 * 60 + 1);
    expect(await problems()).toEqual([]);
    await v.age(f.kot, 5);
    await v.admin.query("UPDATE print_stations SET created_at = now() WHERE id = $1", [pc.id]);
    expect(await problems()).toEqual([]);
    await v.admin.query("UPDATE print_stations SET created_at = now() - interval '1 day' WHERE id = $1", [pc.id]);
    expect(await ids()).toEqual([f.kot]);
    await v.admin.query("UPDATE print_stations SET revoked_at = now() WHERE id = $1", [pc.id]);
    expect(await look()).toEqual({ machines: 0, problems: [] });
  });

  it("tells nobody a price", async () => {
    await ago((await naan()).kot, 61);
    // 120 as a whole value: an id may well have those digits in it.
    expect(JSON.stringify(await look(kitchen))).not.toMatch(/price|total|amount|[:[]"?120(\.0+)?"?[,}\]]/i);
  });
});

describe("dismissing", () => {
  it("hides it from everyone, until somebody asks for it again", async () => {
    const f = await naan();
    await ago(f.kot, 61);
    expect((await dismiss(f.kot, kitchen)).status).toBe(204);
    expect((await dismiss(f.kot)).status).toBe(204);
    expect(await ids()).toEqual([]);
    expect(await ids(kitchen)).toEqual([]);
    await ask({ eventId: f.kot });
    expect(await ids()).toEqual([f.kot]);
    await prints(pc, f.kot);
    expect(await ids()).toEqual([]);
  });
});

describe("a cancellation after its KOT was dismissed", () => {
  const offered = async () => (await device(pc.token, "GET", "jobs")).body as { waiting: { eventId: string; type: string }[] };

  it("is for the kitchen to hear, which was told of the KOT by mouth", async () => {
    const f = await naan();
    await prints(pc, f.kot, "failed", { retryable: false });
    await ago(f.kot, 120);
    await dismiss(f.kot);
    expect(await ids()).toEqual([]);
    const slip = await v.take(f, "Naan", 1);
    expect((await offered()).waiting).toMatchObject([{ eventId: slip, type: "void" }]);
    await v.admin.query("UPDATE print_dismissals SET at = now() - interval '90 seconds' WHERE event_id = $1", [f.kot]);
    await ago(slip, 61);
    expect(await problems()).toMatchObject([{ eventId: slip, type: "void" }]);
    await prints(pc, slip);
    expect(await ids()).toEqual([]);
  });

  it("is not printed a second time when the KOT comes out after all", async () => {
    const f = await naan();
    await prints(pc, f.kot, "failed", { retryable: true });
    await dismiss(f.kot);
    await v.take(f, "Naan", 1);
    expect((await offered()).waiting.map((w) => w.type)).toEqual(["kot", "void"]);
    await prints(pc, f.kot);
    expect((await offered()).waiting).toEqual([]);
  });

  it("stays with a KOT that was cancelled from before it was dismissed, or asked for again since", async () => {
    const f = await naan();
    await prints(pc, f.kot, "failed", { retryable: false });
    const before = await v.take(f, "Naan", 1);
    await ago(f.kot, 120); await ago(before, 100);
    await dismiss(f.kot);
    expect((await offered()).waiting).toEqual([]);
    await v.admin.query("UPDATE print_dismissals SET at = now() - interval '90 seconds' WHERE event_id = $1", [f.kot]);
    await v.take(f, "Naan", 1);
    await ask({ eventId: f.kot });
    expect((await offered()).waiting.map((w) => w.type)).toEqual(["kot"]);
  });
});

describe("print again from the board", () => {
  it("sends a deliberate copy to every machine, though one of them never had the first", async () => {
    const bar = await machine("Bar PC");
    const f = await naan();
    await prints(pc, f.kot);
    await ago(f.kot, 300);
    await dismiss(f.kot);
    expect((await ask({ roundId: f.round.id }, kitchen)).body).toEqual({ machines: 2 });
    expect((await requests()).map((r) => r.s).sort()).toEqual([pc.id, bar.id].sort());
  });

  it("sends one that printed everywhere to every machine, by its round", async () => {
    const bar = await machine("Bar PC");
    const f = await naan();
    await prints(pc, f.kot); await prints(bar, f.kot);
    await ago(f.kot, 300);
    expect((await ask({ roundId: f.round.id }, kitchen)).body).toEqual({ machines: 2 });
    expect((await requests()).map((r) => r.s).sort()).toEqual([pc.id, bar.id].sort());
    // The kitchen has this one. A reprint is no emergency until it is late too.
    expect(await problems()).toEqual([]);
    await v.admin.query("UPDATE print_requests SET created_at = now() - interval '61 seconds' WHERE business_id = $1", [v.biz]);
    expect(await ids()).toEqual([f.kot]);
  });

  it("asks once however often it is pressed", async () => {
    const f = await naan();
    await ago(f.kot, 61);
    await ask({ eventId: f.kot }); await ask({ eventId: f.kot }); await ask({ roundId: f.round.id });
    expect(await requests()).toHaveLength(1);
  });

  it("says when there is nothing to print with, or nothing to print", async () => {
    const f = await naan();
    const waiting = await v.place(await v.table("9"), [{ name: "Naan", quantity: 1 }]);
    expect((await ask({ roundId: waiting.round.id })).status).toBe(404);
    expect((await ask({ eventId: "999999999" })).status).toBe(404);
    await v.admin.query("UPDATE print_stations SET revoked_at = now() WHERE business_id = $1", [v.biz]);
    const r = await ask({ eventId: f.kot });
    expect(r.status).toBe(409);
    expect(r.body.message).toBe("No printer PC is set up");
  });
});

describe("whose tickets they are", () => {
  it("is nobody else's business, the same owner's other branch included", async () => {
    const f = await naan();
    await ago(f.kot, 61);
    const tokens = api.app.get(TokenService, { strict: false });
    const other = (await tokens.issue(stranger.owner, "owner")).accessToken;
    for (const r of [
      await api.call("GET", `/businesses/${v.biz}/print-problems`, { token: other }),
      await ask({ eventId: f.kot }, other),
      await dismiss(f.kot, other),
      await dismiss(f.kot, owner, second.biz),
      await dismiss("nonsense"),
    ]) expect(r.status).toBe(404);
    await second.machine();
    expect((await ask({ eventId: f.kot }, owner, second.biz)).status).toBe(404);
    expect((await look(owner, second.biz)).problems).toEqual([]);
    expect(await ids()).toEqual([f.kot]);
  });
});

it("remembers the update a machine is waiting to install, and forgets it after", async () => {
  const pending = async () => (await v.admin.query("SELECT pending_version AS p FROM print_stations WHERE id = $1", [pc.id])).rows[0].p;
  await api.call("GET", "/print-agent/v1/jobs", { token: pc.token, headers: { "x-update-version": "0.2.0" } });
  expect(await pending()).toBe("0.2.0");
  await api.call("GET", "/print-agent/v1/jobs", { token: pc.token });
  expect(await pending()).toBeNull();
});
