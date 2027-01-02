import { lineAmount } from "@menu/shared";
import type { Order, OrderLine } from "./types";

/** What a table is doing right now, as the Tables page shows it. */
export type TableStatus = "free" | "new" | "kitchen" | "ready" | "served" | "paused";

/**
 * Each table's orders, the one that matters first: the open order, then
 * anything served and not yet paid, newest first.
 *
 * The two lists are separate reads, so an order served in between is in both.
 * The served copy is the later truth and the only one kept.
 */
export function ordersByTable(open: Order[], unpaid: Order[]): Map<string, Order[]> {
  const served = new Set(unpaid.map((o) => o.id));
  const newestFirst = [...unpaid].sort((a, b) => Date.parse(b.placedAt) - Date.parse(a.placedAt));
  const map = new Map<string, Order[]>();
  for (const order of [...open.filter((o) => !served.has(o.id)), ...newestFirst]) {
    const list = map.get(order.table.id);
    if (list) list.push(order);
    else map.set(order.table.id, [order]);
  }
  return map;
}

/** Pausing stops new orders, not the one being cooked, so an order wins. */
export function tableStatus(isActive: boolean, orders: Order[]): TableStatus {
  switch (orders[0]?.status) {
    case "placed":
      return "new";
    case "accepted":
    case "preparing":
      return "kitchen";
    case "ready":
      return "ready";
    case "completed":
      return "served";
    default:
      return isActive ? "free" : "paused";
  }
}

/** When the table's first unsettled order was placed. Null when it is free. */
export function occupiedSince(orders: Order[]): number | null {
  return orders.length > 0 ? Math.min(...orders.map((o) => Date.parse(o.placedAt))) : null;
}

/** "just now", "42 min", "1 h 05 min". */
export function elapsed(since: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes === 0) return "just now";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** The dishes still on an order: a cancelled round keeps its lines, and is not charged for. */
export const standingItems = (order: Order): OrderLine[] =>
  order.rounds.filter((r) => r.status !== "cancelled").flatMap((r) => r.items);

/**
 * The bill's total once served. Before that the bill may predate the latest
 * round, so the lines are added up instead.
 */
export function orderAmount(order: Order): string {
  if (order.status === "completed" && order.bill) return order.bill.total;
  return String(
    standingItems(order).reduce((sum, i) => sum + lineAmount(i.unitPrice ?? 0, i.quantity), 0),
  );
}
