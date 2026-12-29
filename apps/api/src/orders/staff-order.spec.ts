import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TokenService } from "../auth/token.service";
import { TestApi } from "../print-agent/app.testutil";
import { Venue } from "../print-agent/venue.testutil";

/** An order taken by mouth: the owner types it in against a table. */
let v: Venue;
let second: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;
let table: string;
let naan: string;

beforeAll(async () => {
  v = await Venue.create("Staff orders");
  second = await Venue.create("Staff orders, other branch", v);
  kitchenId = await Venue.user(v.admin, "Staff orders Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchenId],
  );
  api = await TestApi.start();
  const tokens = api.app.get(TokenService, { strict: false });
  owner = (await tokens.issue(v.owner, "owner")).accessToken;
  kitchen = (await tokens.issue(kitchenId, "owner")).accessToken;
  // Placing one is what puts the dish on the menu.
  await v.place(await v.table("0"), [{ name: "Naan", quantity: 1 }]);
  naan = v.dishes.get("Naan")!;
}, 20_000);
afterAll(async () => {
  await api.stop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await second.drop();
  await v.drop();
});
beforeEach(async () => {
  table = await v.table("4");
});

const place = (o: { token?: string; biz?: string; items?: unknown[] } = {}) =>
  api.call("POST", `/businesses/${o.biz ?? v.biz}/tables/${table}/orders`, {
    token: o.token ?? owner,
    body: { items: o.items ?? [{ itemId: naan, quantity: 2 }] },
  });

describe("POST tables/:tid/orders", () => {
  it("accepts the round as it is placed, so its KOT fires at once", async () => {
    const r = await place();
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: "accepted", rounds: [{ status: "accepted", seq: 1 }] });
    const kots = (await v.events(r.body.id)).filter((e) => (e.data as { kot?: unknown }).kot);
    expect(kots).toMatchObject([{ data: { kot: { tableLabel: "4", items: [{ name: "Naan", quantity: 2 }] } } }]);
  });

  it("adds a round to an order already open, and leaves the diner's own round alone", async () => {
    const theirs = await v.place(table, [{ name: "Naan", quantity: 1 }]);
    const r = await place();
    expect(r.body.id).toBe(theirs.orderId);
    expect(r.body.rounds).toMatchObject([
      { seq: 1, status: "placed" },
      { seq: 2, status: "accepted" },
    ]);
  });

  it("says what is wrong with an order it will not take, and keeps none of it", async () => {
    await v.admin.query("UPDATE tables SET is_active = false WHERE id = $1", [table]);
    const r = await place();
    expect(r).toMatchObject({ status: 400, body: { message: "This table is no longer taking orders" } });
    const n = await v.admin.query("SELECT count(*)::int AS n FROM orders WHERE table_id = $1", [table]);
    expect(n.rows[0].n).toBe(0);
  });

  it("is for the owner, and for a table of the shop named", async () => {
    expect((await place({ token: kitchen })).status).toBe(404);
    expect((await place({ biz: second.biz })).status).toBe(404);
    expect((await place({ items: [] })).status).toBe(400);
  });
});
