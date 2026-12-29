import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@menu/shared";
import type { Order } from "./types";
import { orderAmount, ordersByTable, tableStatus } from "./table-status";

let n = 0;
function order(tableId: string, status: OrderStatus, over: Partial<Order> = {}): Order {
  n += 1;
  return {
    id: `o${n}`,
    status,
    dailyNumber: n,
    placedAt: new Date(2026, 0, 1, 12, n).toISOString(),
    isRunning: false,
    table: { id: tableId, label: tableId },
    rounds: [],
    items: [],
    ...over,
  };
}

const round = (status: OrderStatus, unitPrice: string, quantity: number) => ({
  id: `r-${status}`,
  seq: 1,
  kotNumber: 1,
  status,
  placedAt: "",
  items: [{ id: "l", nameSnapshot: "Naan", variantSnapshot: null, unitPrice, quantity }],
});

describe("tableStatus", () => {
  it("follows the order at the table", () => {
    const of = (s: OrderStatus) => tableStatus(true, [order("a", s)]);
    expect(of("placed")).toBe("new");
    expect(of("accepted")).toBe("kitchen");
    expect(of("preparing")).toBe("kitchen");
    expect(of("ready")).toBe("ready");
    expect(of("completed")).toBe("served");
  });

  it("is free or paused without one", () => {
    expect(tableStatus(true, [])).toBe("free");
    expect(tableStatus(false, [])).toBe("paused");
  });

  it("does not hide a live order behind a pause", () => {
    expect(tableStatus(false, [order("a", "preparing")])).toBe("kitchen");
  });
});

describe("ordersByTable", () => {
  it("puts the open order ahead of one still to be paid", () => {
    const open = order("a", "placed");
    const owed = order("a", "completed");
    const map = ordersByTable([open], [owed]);
    expect(map.get("a")).toEqual([open, owed]);
    expect(tableStatus(true, map.get("a")!)).toBe("new");
  });

  it("puts the newest unpaid order first", () => {
    const older = order("a", "completed");
    const newer = order("a", "completed");
    expect(ordersByTable([], [older, newer]).get("a")).toEqual([newer, older]);
  });

  it("shows an order once when it is served between the two reads", () => {
    const before = order("a", "ready");
    const after = { ...before, status: "completed" as const };
    expect(ordersByTable([before], [after]).get("a")).toEqual([after]);
  });
});

describe("orderAmount", () => {
  it("leaves out a cancelled round", () => {
    const o = order("a", "preparing", { rounds: [round("preparing", "60", 2), round("cancelled", "500", 1)] });
    expect(orderAmount(o)).toBe("120");
  });

  it("uses the bill once the order is served, not while rounds can still be added", () => {
    const over = { rounds: [round("ready", "60", 2)], bill: { id: "b", total: "126.00", paymentMode: null } };
    expect(orderAmount(order("a", "completed", over))).toBe("126.00");
    expect(orderAmount(order("a", "ready", over))).toBe("120");
  });
});
