import { describe, expect, it } from "vitest";
import { isPrepaid, parcelsInOrder, placeIn, placeOf } from "./place";
import type { Order } from "./types";

const order = (o: Partial<Order> & { kind?: string }) =>
  ({ id: "o", status: "accepted", dailyNumber: 12, placedAt: "2026-12-31T10:00:00Z", rounds: [], items: [],
    isRunning: false, table: { id: "t", label: o.kind === "table" ? "4" : "Parcel", kind: o.kind ?? "parcel" }, ...o }) as Order;

describe("naming where an order goes", () => {
  it("tells parcels apart by number, and by name when there is one", () => {
    expect(placeOf(order({}))).toBe("Parcel #12");
    expect(placeOf(order({ customerName: "Asha" }))).toBe("Parcel #12 · Asha");
    expect(placeIn(order({ customerName: "Asha" }))).toBe("parcel #12");
    expect(placeOf(order({ kind: "table" }))).toBe("Table 4");
    expect(placeIn(order({ kind: "table" }))).toBe("table 4");
  });
});

describe("parcelsInOrder", () => {
  it("puts ready first and unpaid last, the longest waiting first in each", () => {
    const list = [
      order({ id: "owed", status: "completed", placedAt: "2026-12-31T08:00:00Z" }),
      order({ id: "newer", placedAt: "2026-12-31T10:05:00Z" }),
      order({ id: "older" }),
      order({ id: "table", kind: "table" }),
      order({ id: "ready", status: "ready", placedAt: "2026-12-31T10:09:00Z" }),
    ];
    expect(parcelsInOrder([list]).map((o) => o.id)).toEqual(["ready", "older", "newer", "owed"]);
  });
});

describe("isPrepaid", () => {
  it("is only for a parcel still here", () => {
    const bill = { id: "b", total: "10", paymentMode: "upi" as const };
    expect(isPrepaid(order({ bill }))).toBe(true);
    expect(isPrepaid(order({ bill, status: "paid" }))).toBe(false);
    expect(isPrepaid(order({ bill: { ...bill, paymentMode: null } }))).toBe(false);
    expect(isPrepaid(order({}))).toBe(false);
  });
});
