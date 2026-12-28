import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { printableTicket, type PrintableTicket } from "@menu/shared";

type KitchenTicket = Exclude<PrintableTicket, { type: "bill" }>;
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { ADMIN_URL, APP_URL, Venue } from "./venue.testutil";

/** Tickets are frozen by the database when they fire. Only a real one can show it. */
let v: Venue;
beforeAll(async () => { v = await Venue.create("Kot Events"); });
afterAll(() => v.drop());

const tickets = async (orderId: string): Promise<KitchenTicket[]> =>
  (await v.events(orderId)).flatMap((e) => {
    const t = printableTicket(e);
    return t && t.type !== "bill" ? [t] : [];
  });
const lines = (t: KitchenTicket) => t.contents.items.map((i) => `${i.quantity} ${i.name}`);

describe("a round reaching the kitchen", () => {
  it.each(["accepted", "preparing", "ready"] as const)("fires one KOT when it goes straight to %s", async (to) => {
    const t = await v.table("T9");
    const { orderId, round } = await v.place(t, [{ name: "Biryani", quantity: 2 }, { name: "Naan", quantity: 3 }]);
    await v.setRound(orderId, round.id, to);

    const [ticket, ...rest] = await tickets(orderId);
    expect(rest).toEqual([]);
    expect(ticket!.type).toBe("kot");
    expect(lines(ticket!).sort()).toEqual(["2 Biryani", "3 Naan"]);
    expect(ticket!.contents).toMatchObject({ tableLabel: "T9", kotNumber: round.kotNumber, seq: 1, isRunning: false, note: null });
    expect(Math.abs(Date.parse(ticket!.contents.at) - Date.now())).toBeLessThan(60_000);
  });

  it("does not fire again as the round moves on", async () => {
    const { orderId, round } = await v.place(await v.table(), [{ name: "Naan", quantity: 1 }]);
    for (const s of ["accepted", "preparing", "ready"] as const) await v.setRound(orderId, round.id, s);
    expect(await tickets(orderId)).toHaveLength(1);
  });

  it.each(["completed", "cancelled"] as const)("fires nothing for a round that goes from placed to %s", async (to) => {
    const { orderId, round } = await v.place(await v.table(), [{ name: "Naan", quantity: 1 }]);
    await v.setRound(orderId, round.id, to);
    expect(await tickets(orderId)).toEqual([]);
  });

  it("carries no price", async () => {
    const { orderId, round } = await v.place(await v.table(), [{ name: "Naan", quantity: 1 }]);
    await v.setRound(orderId, round.id, "accepted");
    expect(JSON.stringify((await v.events(orderId)).map((e) => e.data))).not.toMatch(/price|[:[]"?120(\.0+)?"?[,}\]]/i);
  });
});

describe("a cancellation after the kitchen has the KOT", () => {
  async function cooking(dishes = [{ name: "Naan", quantity: 3 }, { name: "Dal", quantity: 1 }]) {
    const table = await v.table();
    const { orderId, round } = await v.place(table, dishes);
    await v.setRound(orderId, round.id, "preparing");
    return { table, orderId, round };
  }

  it("voids the units a diner took off, and leaves the KOT as it was", async () => {
    const { table, orderId, round } = await cooking();
    const naan = round.items.find((i) => i.name === "Naan")!;
    await v.cancel(table, [{ orderItemId: naan.id, quantity: 1 }]);

    const [kot, slip, ...rest] = await tickets(orderId);
    expect(rest).toEqual([]);
    expect(slip!.type).toBe("void");
    expect(lines(slip!)).toEqual(["1 Naan"]);
    expect(slip!.contents.kotNumber).toBe(round.kotNumber);
    expect(lines(kot!).sort()).toEqual(["1 Dal", "3 Naan"]);
  });

  it("voids an emptied round once, not twice", async () => {
    const { table, orderId } = await cooking();
    await v.cancel(table, null);
    expect((await v.events(orderId)).map((e) => e.kind)).toContain("round.cancelled");

    const voids = (await tickets(orderId)).filter((t) => t.type === "void");
    expect(voids).toHaveLength(1);
    expect(lines(voids[0]!).sort()).toEqual(["1 Dal", "3 Naan"]);
  });

  it("voids what is left when staff cancel the round", async () => {
    const { table, orderId, round } = await cooking();
    await v.cancel(table, [{ orderItemId: round.items.find((i) => i.name === "Dal")!.id, quantity: 1 }]);
    await v.setRound(orderId, round.id, "cancelled");
    const voids = (await tickets(orderId)).filter((t) => t.type === "void");
    expect(voids.map(lines)).toEqual([["1 Dal"], ["3 Naan"]]);
  });

  it("gives each round its own slip", async () => {
    const { table, orderId, round } = await cooking([{ name: "Naan", quantity: 1 }]);
    const second = (await v.place(table, [{ name: "Dal", quantity: 1 }])).round;
    await v.setRound(orderId, second.id, "ready");
    await v.cancel(table, null);
    const voids = (await tickets(orderId)).filter((t) => t.type === "void");
    expect(voids.map((t) => t.contents.kotNumber).sort()).toEqual([round.kotNumber, second.kotNumber].sort());
  });

  it("says nothing when the kitchen never had it", async () => {
    const table = await v.table();
    const { orderId } = await v.place(table, [{ name: "Naan", quantity: 1 }]);
    await v.cancel(table, null);
    expect(await tickets(orderId)).toEqual([]);
  });
});

/** The two orders of an accept and a cancel that overlap, with the first held open. */
describe("an accept and a cancel at the same moment", () => {
  async function twoRounds() {
    const table = await v.table();
    const first = await v.place(table, [{ name: "Naan", quantity: 2 }, { name: "Dal", quantity: 1 }]);
    await v.place(table, [{ name: "Chai", quantity: 1 }]);
    const naan = first.round.items.find((i) => i.name === "Naan")!;
    return { table, ...first, lines: JSON.stringify([{ orderItemId: naan.id, quantity: 2 }]) };
  }

  async function agree(orderId: string) {
    const all = await tickets(orderId);
    const kot = all.find((t) => t.type === "kot")!;
    expect(all.some((t) => t.type === "void")).toBe(lines(kot).includes("2 Naan"));
  }

  it("agree when the cancel is first", async () => {
    const { table, orderId, round, lines: json } = await twoRounds();
    const phone = new Client({ connectionString: APP_URL });
    await phone.connect();
    await phone.query("BEGIN");
    await phone.query("SELECT cancel_table_order($1, $2::jsonb, 'changed_mind', NULL)", [table, json]);
    const accept = v.setRound(orderId, round.id, "preparing");
    await sleep(300);
    await phone.query("COMMIT");
    await phone.end();
    await accept;
    await agree(orderId);
  });

  it("agree when the accept is first", async () => {
    const { table, orderId, round, lines: json } = await twoRounds();
    let cancel: Promise<unknown> = Promise.resolve();
    await v.setRound(orderId, round.id, "preparing", async () => {
      cancel = v.cancel(table, JSON.parse(json));
      await sleep(300);
    });
    await cancel;
    await agree(orderId);
  });

  it("do not deadlock when the cancel empties the round", async () => {
    // The cancel holds the order and goes on to close the round; the accept
    // holds the round and goes on to update the order. A third connection
    // sitting on the dish makes both reach their halfway point.
    const { table, orderId, round } = await twoRounds();
    const pause = new Client({ connectionString: ADMIN_URL });
    await pause.connect();
    await pause.query("BEGIN");
    await pause.query("SELECT 1 FROM order_items WHERE round_id = $1 FOR UPDATE", [round.id]);
    const cancel = v.cancel(table, round.items.map((d) => ({ orderItemId: d.id, quantity: d.quantity })));
    await sleep(200);
    const accept = v.setRound(orderId, round.id, "preparing");
    await sleep(200);
    await pause.query("COMMIT");
    await pause.end();

    const [cancelled, accepted] = await Promise.allSettled([cancel, accept]);
    expect(cancelled.status).toBe("fulfilled");
    // Refused for the true reason, not with a database error.
    expect(String((accepted as PromiseRejectedResult).reason)).toContain("Round 1 is cancelled");
    expect(await tickets(orderId)).toEqual([]);
  });
});
