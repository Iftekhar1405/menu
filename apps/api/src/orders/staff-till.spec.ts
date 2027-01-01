import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TokenService } from "../auth/token.service";
import { TestApi } from "../print-agent/app.testutil";
import { Venue } from "../print-agent/venue.testutil";

/** Everything the owner does to an order from the Tables page, after it is placed. */
let v: Venue;
let second: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;
let table: string;
let naan: string;
let dal: string;

beforeAll(async () => {
  v = await Venue.create("Till");
  second = await Venue.create("Till, somebody else");
  kitchenId = await Venue.user(v.admin, "Till Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchenId],
  );
  api = await TestApi.start();
  const tokens = api.app.get(TokenService, { strict: false });
  owner = (await tokens.issue(v.owner, "owner")).accessToken;
  kitchen = (await tokens.issue(kitchenId, "owner")).accessToken;
  await v.place(await v.table("0"), [{ name: "Naan", quantity: 1 }, { name: "Dal", quantity: 1 }]);
  naan = v.dishes.get("Naan")!;
  dal = v.dishes.get("Dal")!;
}, 30_000);
afterAll(async () => {
  await api.stop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await second.drop();
  await v.drop();
});
beforeEach(async () => {
  table = await v.table("4");
});

const call = (method: string, path: string, body?: unknown, token = owner) =>
  api.call(method, `/businesses/${v.biz}${path}`, { token, body });

/** Two naan and a dal, 120 each. */
async function placed(extra: Record<string, unknown> = {}) {
  const r = await call("POST", `/tables/${table}/orders`, {
    items: [{ itemId: naan, quantity: 2 }, { itemId: dal, quantity: 1 }], ...extra,
  });
  expect(r.status).toBe(201);
  const line = (name: string) => r.body.items.find((i: { nameSnapshot: string }) => i.nameSnapshot === name);
  return { id: r.body.id as string, round: r.body.rounds.at(-1), naan: line("Naan"), dal: line("Dal"), body: r.body };
}
const paper = async (id: string) =>
  (await v.events(id)).filter((e) => (e.data as any).kot || (e.data as any).void).map((e) => ({ kind: e.kind, ...(e.data as any) }));
const bill = async (id: string) => (await call("POST", `/orders/${id}/bill`)).body;

describe("placing", () => {
  it("takes part quantities and notes, and puts the notes on the KOT", async () => {
    const r = await call("POST", `/tables/${table}/orders`, {
      items: [{ itemId: naan, quantity: 0.25, note: "extra butter" }], note: "birthday table",
    });
    expect(r.body).toMatchObject({ note: "birthday table", items: [{ quantity: 0.25, note: "extra butter" }] });
    expect(await paper(r.body.id)).toMatchObject([
      { kot: { note: "birthday table", items: [{ quantity: 0.25, note: "extra butter" }] } },
    ]);
  });

  it("prints nothing when told not to, and can print it later", async () => {
    const o = await placed({ printKot: false });
    expect(o.round).toMatchObject({ status: "accepted", kotState: "skipped" });
    expect(await paper(o.id)).toEqual([]);
    const r = await call("POST", `/orders/${o.id}/rounds/${o.round.id}/kot`);
    expect(r.body.rounds[0].kotState).toBe("sent");
    expect(await paper(o.id)).toMatchObject([{ kot: { updated: false } }]);
  });

  it("does not let an unticked box silence the next order", async () => {
    await placed({ printKot: false });
    const next = await placed();
    expect(await paper(next.id)).toHaveLength(1);
  });
});

describe("changing a line", () => {
  it("changes quantity and price, and the bill follows", async () => {
    const o = await placed();
    expect((await bill(o.id)).total).toBe("360.00");
    const q = await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { quantity: 1.5 });
    expect(q.body.rounds[0].kotState).toBe("changed");
    expect((await bill(o.id)).total).toBe("300.00");
    await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { unitPrice: 99.5 });
    const b = await bill(o.id);
    expect(b.lines).toMatchObject([{ name: "Naan", quantity: 1.5, lineTotal: "149.25" }, { name: "Dal", quantity: 1 }]);
    expect(b.total).toBe("269.00");
  });

  it("rounds a part of a price once, so the bill adds up", async () => {
    const o = await placed();
    await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { quantity: 0.25, unitPrice: 99.99 });
    const b = await bill(o.id);
    const sum = b.lines.reduce((n: number, l: { lineTotal: string }) => n + Number(l.lineTotal), 0);
    expect(sum).toBe(145);
    expect(Number(b.subtotal) + Number(b.taxTotal) + Number(b.serviceCharge) + Number(b.roundOff)).toBeCloseTo(Number(b.total), 2);
  });

  it("sends an updated KOT, once, with a price change not counting as news", async () => {
    const o = await placed();
    const p = await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { unitPrice: 10 });
    expect(p.body.rounds[0].kotState).toBe("sent");
    await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { quantity: 3 });
    await call("POST", `/orders/${o.id}/rounds/${o.round.id}/kot`);
    expect((await paper(o.id)).at(-1)).toMatchObject({
      kind: "round.kot", kot: { updated: true, items: expect.arrayContaining([expect.objectContaining({ name: "Naan", quantity: 3 })]) },
    });
  });

  it("logs who changed what, and keeps prices from the kitchen and the log from the diner", async () => {
    const o = await placed();
    await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { unitPrice: 50, note: "burnt" });
    const mine = (await call("GET", `/orders/${o.id}/events`)).body.at(-1);
    expect(mine).toMatchObject({ kind: "item.changed", actorId: v.owner, data: { price: { from: "120.00", to: "50.00" }, note: "burnt" } });
    expect((await call("GET", `/orders/${o.id}/events`, undefined, kitchen)).body.at(-1).data.price).toBeUndefined();
    const diner = await v.admin.query("SELECT get_table_order($1) AS o", [table]);
    expect(JSON.stringify(diner.rows[0].o.events)).not.toMatch(/burnt|item\.changed|"kot"/);
  });

  it("refuses nonsense, the kitchen, and another shop", async () => {
    const o = await placed();
    const path = `/orders/${o.id}/items/${o.naan.id}`;
    for (const bad of [{}, { quantity: 0 }, { quantity: 0.125 }, { unitPrice: -1 }]) {
      expect((await call("PATCH", path, bad)).status).toBe(400);
    }
    expect((await call("PATCH", path, { quantity: 1 }, kitchen)).status).toBe(404);
    const stranger = (await api.app.get(TokenService, { strict: false }).issue(second.owner, "owner")).accessToken;
    expect((await call("PATCH", path, { quantity: 1 }, stranger)).status).toBe(404);
    expect((await api.call("PATCH", `/businesses/${second.biz}${path}`, { token: stranger, body: { quantity: 1 } })).status).toBe(404);
  });
});

describe("removing a line", () => {
  it("takes it off the order and the bill, and prints a slip", async () => {
    const o = await placed();
    await bill(o.id);
    const r = await call("POST", `/orders/${o.id}/items/${o.dal.id}/remove`, { printKot: true });
    expect(r.body.items).toHaveLength(1);
    expect(r.body.cancellations).toMatchObject([{ nameSnapshot: "Dal", quantity: 1, cancelledBy: "staff" }]);
    expect((await paper(o.id)).at(-1)).toMatchObject({ void: { items: [{ name: "Dal", quantity: 1 }] } });
    expect((await bill(o.id)).total).toBe("240.00");
  });

  it("prints no slip when told not to, and closes an order it empties", async () => {
    const o = await placed();
    await call("POST", `/orders/${o.id}/items/${o.dal.id}/remove`, { printKot: false });
    const r = await call("POST", `/orders/${o.id}/items/${o.naan.id}/remove`, { printKot: false });
    expect(r.body.status).toBe("cancelled");
    expect(await paper(o.id)).toHaveLength(1);
  });

  it("will not empty an order already served", async () => {
    const o = await placed();
    await call("PATCH", `/orders/${o.id}/status`, { status: "completed" });
    expect((await call("POST", `/orders/${o.id}/items/${o.dal.id}/remove`, {})).status).toBe(201);
    expect((await call("POST", `/orders/${o.id}/items/${o.naan.id}/remove`, {})).status).toBe(409);
  });
});

describe("cancelling the order", () => {
  it.each([[true, 2], [false, 1]])("with the slip %s leaves %i tickets", async (printKot, tickets) => {
    const o = await placed();
    const r = await call("PATCH", `/orders/${o.id}/status`, { status: "cancelled", printKot });
    expect(r.body.status).toBe("cancelled");
    expect(await paper(o.id)).toHaveLength(tickets);
  });
});

describe("cancelling one round", () => {
  /** Two rounds of 360 each, the first served if asked. */
  async function rounds(serveFirst: boolean) {
    const a = await placed();
    const b = await placed();
    expect(b.id).toBe(a.id);
    if (serveFirst) await call("PATCH", `/orders/${a.id}/rounds/${a.round.id}/status`, { status: "completed" });
    return { id: a.id, first: a.round.id as string, second: b.round.id as string };
  }
  const cancel = (id: string, round: string, printKot = true) =>
    call("PATCH", `/orders/${id}/rounds/${round}/status`, { status: "cancelled", printKot });

  it("leaves the other round being made, and takes its money off a bill already made", async () => {
    const o = await rounds(false);
    expect((await bill(o.id)).total).toBe("720.00");
    const r = await cancel(o.id, o.second);
    expect(r.body.status).toBe("accepted");
    expect((await call("GET", `/orders/${o.id}/bill/preview`)).body).toEqual({ total: "360.00" });
    const b = await bill(o.id);
    expect(b.total).toBe("360.00");
    expect(b.lines).toMatchObject([{ name: "Naan", quantity: 2 }, { name: "Dal", quantity: 1 }]);
  });

  it("leaves a served round to be paid for, and the diner's total without the other", async () => {
    const o = await rounds(true);
    expect((await cancel(o.id, o.second)).body.status).toBe("completed");
    const seen = (await v.admin.query("SELECT get_table_order($1) AS o", [table])).rows[0].o;
    expect(Number(seen.total)).toBe(360);
    expect(seen.items).toHaveLength(2);
    const paid = await call("POST", `/orders/${o.id}/close`, { mode: "cash" });
    expect(paid.body).toMatchObject({ order: { status: "paid" }, bill: { total: "360.00" } });
  });

  it("does the same when everything unserved is cancelled at once", async () => {
    const o = await rounds(true);
    expect((await call("PATCH", `/orders/${o.id}/status`, { status: "cancelled" })).body.status).toBe("completed");
    expect((await bill(o.id)).total).toBe("360.00");
  });

  it.each([[true, 3], [false, 2]])("with the slip %s leaves %i tickets", async (printKot, tickets) => {
    const o = await rounds(false);
    await cancel(o.id, o.second, printKot);
    expect(await paper(o.id)).toHaveLength(tickets);
  });

  it("refuses a round already served, and the kitchen", async () => {
    const o = await rounds(true);
    expect((await cancel(o.id, o.first)).status).toBe(409);
    const r = await call("PATCH", `/orders/${o.id}/rounds/${o.second}/status`, { status: "cancelled" }, kitchen);
    expect(r.status).toBe(403);
  });
});

describe("closing the table", () => {
  it("shows the amount without making a bill", async () => {
    const o = await placed();
    expect((await call("GET", `/orders/${o.id}/bill/preview`)).body).toEqual({ total: "360.00" });
    const n = await v.admin.query("SELECT count(*)::int AS n FROM bills WHERE order_id = $1", [o.id]);
    expect(n.rows[0].n).toBe(0);
  });

  it("serves and pays in one go, frees the table, and then nothing can be changed", async () => {
    const o = await placed();
    const r = await call("POST", `/orders/${o.id}/close`, { mode: "upi" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ order: { status: "paid" }, bill: { total: "360.00", paymentMode: "upi" } });
    expect(r.body.order.rounds[0].status).toBe("completed");
    expect((await call("PATCH", `/orders/${o.id}/items/${o.naan.id}`, { quantity: 1 })).status).toBe(409);
    expect((await call("POST", `/orders/${o.id}/close`, { mode: "cash" })).status).toBe(409);
    expect((await placed()).id).not.toBe(o.id);
  });

  it("closes one that was already served", async () => {
    const o = await placed();
    await call("PATCH", `/orders/${o.id}/status`, { status: "completed" });
    expect((await call("POST", `/orders/${o.id}/close`, { mode: "cash" })).body.order.status).toBe("paid");
  });

  it("keeps a paid bill as it was paid, whatever the clocks say", async () => {
    const o = await placed();
    await call("POST", `/orders/${o.id}/close`, { mode: "cash" });
    await v.admin.query("UPDATE order_items SET changed_at = now() + interval '1 hour' WHERE order_id = $1", [o.id]);
    expect(await bill(o.id)).toMatchObject({ paymentMode: "cash" });
  });
});
