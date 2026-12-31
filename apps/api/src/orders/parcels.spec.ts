import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TokenService } from "../auth/token.service";
import { TestApi } from "../print-agent/app.testutil";
import { Venue } from "../print-agent/venue.testutil";

/** Orders to take away: many open at once, and paid before or at pickup. */
let v: Venue;
let second: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;
let table: string;
let naan: string;

beforeAll(async () => {
  v = await Venue.create("Parcels");
  second = await Venue.create("Parcels, somebody else");
  kitchenId = await Venue.user(v.admin, "Parcel Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchenId],
  );
  await v.admin.query(
    `UPDATE businesses SET service_charge_enabled = true, service_charge_rate = 10 WHERE id = $1`,
    [v.biz],
  );
  api = await TestApi.start();
  const tokens = api.app.get(TokenService, { strict: false });
  owner = (await tokens.issue(v.owner, "owner")).accessToken;
  kitchen = (await tokens.issue(kitchenId, "owner")).accessToken;
  table = await v.table("4");
  await v.place(table, [{ name: "Naan", quantity: 1 }]);
  naan = v.dishes.get("Naan")!;
}, 30_000);
afterAll(async () => {
  await api.stop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await second.drop();
  await v.drop();
});

const call = (method: string, path: string, body?: unknown, token = owner) =>
  api.call(method, `/businesses/${v.biz}${path}`, { token, body });
const items = (quantity = 1) => [{ itemId: naan, quantity }];
const parcel = async (extra: Record<string, unknown> = {}) => {
  const r = await call("POST", "/parcels", { items: items(), ...extra });
  expect(r.status).toBe(201);
  return r.body;
};

describe("placing parcels", () => {
  it("keeps parcels placed at the same moment apart", async () => {
    const all = await Promise.all([parcel(), parcel(), parcel()]);
    expect(new Set(all.map((o) => o.id)).size).toBe(3);
    expect(new Set(all.map((o) => o.table.id)).size).toBe(3);
    for (const o of all) {
      expect(o).toMatchObject({ status: "accepted", isRunning: false, table: { kind: "parcel", label: "Parcel" } });
      expect(o.items).toHaveLength(1);
    }
  });

  it("puts the customer on the order and the KOT", async () => {
    const o = await parcel({ customerName: "Asha", customerPhone: "98000 11122", note: "no onion" });
    expect(o).toMatchObject({ customerName: "Asha", customerPhone: "98000 11122", note: "no onion" });
    const kot = (await v.events(o.id)).map((e) => (e.data as any).kot).find(Boolean);
    expect(kot).toMatchObject({ tableLabel: "Parcel", customer: "Asha", note: "no onion" });
  });

  it("uses a slot again without calling the next customer a returning table", async () => {
    const first = await parcel({ customerName: "Asha" });
    await call("POST", `/orders/${first.id}/close`, { mode: "cash" });
    const next = [await parcel(), await parcel(), await parcel(), await parcel(), await parcel()];
    const reused = next.find((o) => o.table.id === first.table.id);
    expect(reused).toMatchObject({ isRunning: false, customerName: null });
  });

  it("adds to the parcel asked for, and not to whoever has its slot now", async () => {
    const o = await parcel();
    const more = await call("POST", `/parcels/${o.id}/rounds`, { items: items(0.5) });
    expect(more.status).toBe(201);
    expect(more.body.id).toBe(o.id);
    expect(more.body.rounds).toHaveLength(2);
    await call("POST", `/orders/${o.id}/close`, { mode: "upi" });
    expect((await call("POST", `/parcels/${o.id}/rounds`, { items: items() })).status).toBe(409);
  });

  it("never shows up as a table", async () => {
    const o = await parcel();
    const tables = (await call("GET", "/tables")).body;
    expect(tables.map((t: { id: string }) => t.id)).not.toContain(o.table.id);
    expect((await call("DELETE", `/tables/${o.table.id}`)).status).toBe(404);
    expect((await call("POST", `/tables/${o.table.id}/orders`, { items: items() })).status).toBe(404);
  });
});

describe("paying for a parcel", () => {
  it("can be paid first, stays with the kitchen, and is settled when handed over", async () => {
    const o = await parcel();
    const paid = await call("POST", `/parcels/${o.id}/payment`, { mode: "upi" });
    expect(paid.body).toMatchObject({ status: "accepted", bill: { paymentMode: "upi" } });
    const board = (await call("GET", "/orders?scope=open", undefined, kitchen)).body;
    expect(board.map((x: { id: string }) => x.id)).toContain(o.id);

    const line = o.items[0].id;
    expect((await call("POST", `/parcels/${o.id}/rounds`, { items: items() })).status).toBe(409);
    expect((await call("PATCH", `/orders/${o.id}/items/${line}`, { quantity: 2 })).status).toBe(409);
    expect((await call("POST", `/orders/${o.id}/items/${line}/remove`, {})).status).toBe(409);
    expect((await call("PATCH", `/orders/${o.id}/status`, { status: "cancelled" })).status).toBe(409);
    expect((await call("PATCH", `/orders/${o.id}/rounds/${o.rounds[0].id}/status`, { status: "cancelled" })).status).toBe(409);
    expect((await call("POST", `/parcels/${o.id}/payment`, { mode: "cash" })).status).toBe(409);

    const done = await call("PATCH", `/orders/${o.id}/status`, { status: "completed" });
    expect(done.body).toMatchObject({ status: "paid", bill: { paymentMode: "upi" } });
  });

  it("is settled too when its last round is served", async () => {
    const o = await parcel();
    await call("POST", `/parcels/${o.id}/payment`, { mode: "cash" });
    await call("PATCH", `/orders/${o.id}/rounds/${o.rounds[0].id}/status`, { status: "ready" }, kitchen);
    const done = await call("PATCH", `/orders/${o.id}/rounds/${o.rounds[0].id}/status`, { status: "completed" });
    expect(done.body.status).toBe("paid");
  });

  it("can have its payment undone, and then be changed and cancelled", async () => {
    const o = await parcel();
    await call("POST", `/parcels/${o.id}/payment`, { mode: "cash" });
    expect((await call("POST", `/parcels/${o.id}/payment/undo`)).body.bill.paymentMode).toBeNull();
    const changed = await call("PATCH", `/orders/${o.id}/items/${o.items[0].id}`, { quantity: 3 });
    expect(changed.body.items[0].quantity).toBe(3);
    const again = await call("POST", `/parcels/${o.id}/payment`, { mode: "card" });
    expect(again.body.bill).toMatchObject({ paymentMode: "card", total: "360" });
    await call("POST", `/parcels/${o.id}/payment/undo`);
    expect((await call("PATCH", `/orders/${o.id}/status`, { status: "cancelled" })).body.status).toBe("cancelled");
  });

  it("charges no service, and is in the sales under Parcel", async () => {
    const o = await parcel();
    await call("POST", `/orders/${o.id}/close`, { mode: "cash" });
    const bill = (await call("GET", `/orders/${o.id}/bill`)).body;
    expect(bill).toMatchObject({ tableLabel: "Parcel", serviceCharge: "0.00", total: "120.00" });
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const report = await call("GET", `/analytics?from=${from}&to=${day}&tables=Parcel`);
    expect(report.body.tables).toMatchObject([{ label: "Parcel" }]);
  });

  it("is not a way to pay early for a table", async () => {
    const r = await call("POST", `/tables/${table}/orders`, { items: items() });
    expect((await call("POST", `/parcels/${r.body.id}/payment`, { mode: "cash" })).status).toBe(404);
  });
});

describe("who may", () => {
  it("lets only the owner place, change and be paid for parcels", async () => {
    const o = await parcel({ customerName: "Asha", customerPhone: "9800011122" });
    const others = [kitchen, (await api.app.get(TokenService, { strict: false }).issue(second.owner, "owner")).accessToken];
    for (const token of others) {
      for (const [method, path, body] of [
        ["POST", "/parcels", { items: items() }],
        ["POST", `/parcels/${o.id}/rounds`, { items: items() }],
        ["PATCH", `/parcels/${o.id}/customer`, { customerName: "X" }],
        ["POST", `/parcels/${o.id}/payment`, { mode: "cash" }],
        ["POST", `/parcels/${o.id}/payment/undo`, undefined],
      ] as const) {
        expect((await call(method, path, body, token)).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      }
    }
    const seen = (await call("GET", "/orders?scope=open", undefined, kitchen)).body.find((x: { id: string }) => x.id === o.id);
    expect(seen.customerName).toBe("Asha");
    expect(seen).not.toHaveProperty("customerPhone");
  });

  it("changes the name, and marks the KOT out of date", async () => {
    const o = await parcel({ customerName: "Asha", customerPhone: "9800011122" });
    const r = await call("PATCH", `/parcels/${o.id}/customer`, { customerName: "Ravi" });
    expect(r.body).toMatchObject({ customerName: "Ravi", customerPhone: "9800011122", rounds: [{ kotState: "changed" }] });
  });
});
