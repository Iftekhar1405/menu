import { placeName } from "@menu/shared";
import type { Order } from "./types";

type Placed = Pick<Order, "dailyNumber" | "customerName"> & { table: { label: string; kind?: string } };

export const isParcel = (order: { table: { kind?: string } }): boolean => order.table.kind === "parcel";

/** Where an order is going, as a heading: "Table 4", or "Parcel #12 · Asha". */
export const placeOf = (order: Placed): string =>
  isParcel(order)
    ? `Parcel #${order.dailyNumber}${order.customerName ? ` · ${order.customerName}` : ""}`
    : placeName(order.table.label);

/** The same in the middle of a sentence. */
export const placeIn = (order: Placed): string =>
  isParcel(order) ? `parcel #${order.dailyNumber}` : `table ${order.table.label}`;

/** Paid for and not handed over yet. Its bill is the customer's, so it is not to be changed. */
export const isPrepaid = (order: Pick<Order, "status" | "bill">): boolean =>
  order.status !== "paid" && order.status !== "cancelled" && Boolean(order.bill?.paymentMode);

const TURN: Partial<Record<Order["status"], number>> = { ready: 0, completed: 2 };

/** What can be handed over now, then what is being made, then what is owed for. */
export const parcelsInOrder = (orders: Iterable<Order[]>): Order[] =>
  [...orders]
    .flat()
    .filter(isParcel)
    .sort(
      (a, b) =>
        (TURN[a.status] ?? 1) - (TURN[b.status] ?? 1) || Date.parse(a.placedAt) - Date.parse(b.placedAt),
    );
