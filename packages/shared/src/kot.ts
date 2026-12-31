import { z } from "zod";
import { roundQuantity } from "./quantity";

/**
 * What a kitchen ticket says, frozen when it fires.
 *
 * Written into order_events.data by the database (kot_contents in SQL) and
 * never rebuilt from order_items: cancelling deletes or shrinks those rows,
 * so a ticket built later would describe an order that never went to the
 * kitchen. No prices, because the kitchen sees none anywhere.
 */
const kotLineSchema = z.object({
  quantity: z.number().positive(),
  name: z.string(),
  variant: z.string().nullable(),
  /** Absent on tickets from before lines had notes. */
  note: z.string().nullish(),
});

const kotContentsSchema = z.object({
  token: z.number().int(),
  tableLabel: z.string(),
  /** Who a parcel is for. */
  customer: z.string().nullish(),
  kotNumber: z.number().int(),
  seq: z.number().int(),
  isRunning: z.boolean(),
  note: z.string().nullable(),
  at: z.string(),
  items: z.array(kotLineSchema).min(1),
  /** The round as staff have since changed it, in place of an earlier KOT. */
  updated: z.boolean().optional(),
});

export type KotLine = z.infer<typeof kotLineSchema>;
export type KotContents = z.infer<typeof kotContentsSchema>;

/** A bill sent to one machine. No prices: they are put on the paper when it is claimed. */
const billTicketSchema = z.object({
  stationId: z.string(),
  billNumber: z.number().int(),
  token: z.number().int(),
  tableLabel: z.string(),
});
export type BillJob = z.infer<typeof billTicketSchema>;

export type PrintableTicket =
  | { type: "kot" | "void"; contents: KotContents }
  | { type: "bill"; contents: BillJob };

const eventDataSchema = z.object({ kot: z.unknown(), void: z.unknown(), bill: z.unknown() }).partial();

/**
 * The ticket an order event carries, or null.
 *
 * Decided by what the event carries and not by its kind, so an event added
 * by some other feature, or logged before tickets were frozen, prints
 * nothing.
 */
export function printableTicket(e: { kind: string; data: unknown }): PrintableTicket | null {
  const data = eventDataSchema.safeParse(e.data);
  if (!data.success) return null;
  for (const type of ["kot", "void"] as const) {
    const contents = kotContentsSchema.safeParse(data.data[type]);
    if (contents.success) return { type, contents: contents.data };
  }
  const bill = billTicketSchema.safeParse(data.data.bill);
  return bill.success ? { type: "bill", contents: bill.data } : null;
}

/**
 * A KOT with later cancellations taken out of it.
 *
 * Matched on name and variant, the only things both slips carry. Identical
 * lines are interchangeable to a cook, so which of two is reduced does not
 * matter; that a half plate is never taken off a full one does.
 */
export function applyVoids(
  kot: KotContents,
  voids: KotContents[],
): { remaining: KotLine[]; cancelled: KotLine[] } {
  const remaining = kot.items.map((i) => ({ ...i }));
  const cancelled: KotLine[] = [];
  const same = (a: KotLine, b: KotLine) => a.name === b.name && a.variant === b.variant;

  for (const gone of voids.flatMap((v) => v.items)) {
    let left = gone.quantity;
    for (const item of remaining) {
      if (left === 0) break;
      if (!same(item, gone)) continue;
      const taken = Math.min(left, item.quantity);
      item.quantity = roundQuantity(item.quantity - taken);
      left = roundQuantity(left - taken);
    }
    const taken = roundQuantity(gone.quantity - left);
    if (taken === 0) continue;
    const listed = cancelled.find((c) => same(c, gone));
    if (listed) listed.quantity = roundQuantity(listed.quantity + taken);
    else cancelled.push({ ...gone, quantity: taken });
  }

  return { remaining: remaining.filter((i) => i.quantity > 0), cancelled };
}
