import { z } from "zod";

/**
 * How much of a dish: 2, 0.5, 0.25. Two decimal places, never more.
 *
 * Held as a plain number, so sums are rounded back to two places: three
 * lots of 0.1 are 0.3 and not 0.30000000000000004 on somebody's KOT.
 */
export const MAX_QUANTITY = 99;

/** What + and − change a line already ordered by. */
export const QUANTITY_STEP = 0.5;

export const roundQuantity = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export const sumQuantity = (lines: { quantity: number }[]): number =>
  roundQuantity(lines.reduce((n, l) => n + l.quantity, 0));

const twoPlaces = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

export const quantitySchema = z
  .number()
  .positive("Enter a quantity above 0")
  .max(MAX_QUANTITY, `Enter a quantity up to ${MAX_QUANTITY}`)
  .refine(twoPlaces, "Use at most 2 decimal places");

/** A line's money, in paise until the end. */
export const lineAmount = (unitPrice: string | number, quantity: number): number =>
  Math.round(Math.round(Number(unitPrice) * 100) * quantity) / 100;

/** What somebody typed, or null if it is not a number that will be taken. */
export function parseQuantity(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && quantitySchema.safeParse(n).success ? n : null;
}

export function parsePrice(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && staffPriceSchema.safeParse(n).success ? n : null;
}

const staffPriceSchema = z
  .number()
  .nonnegative("Price cannot be negative")
  .max(9_999_999.99, "Price is too large")
  .refine(twoPlaces, "Price can have at most 2 decimal places");

const noteSchema = z.string().trim().max(200, "Keep the note under 200 characters");
const printKot = z.boolean().default(true);

/** An order staff type in against a table. */
export const staffOrderSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        variantId: z.string().uuid().nullish(),
        quantity: quantitySchema,
        note: noteSchema.nullish(),
      }),
    )
    .min(1)
    .max(60),
  note: noteSchema.nullish(),
  printKot,
});
export type StaffOrderInput = z.infer<typeof staffOrderSchema>;

/** A change to one line of an order. Only what is sent is changed. */
export const editOrderItemSchema = z
  .object({
    quantity: quantitySchema.optional(),
    unitPrice: staffPriceSchema.optional(),
    note: noteSchema.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type EditOrderItemInput = z.infer<typeof editOrderItemSchema>;

export const orderNoteSchema = z.object({ note: noteSchema.nullable() });
export const printKotSchema = z.object({ printKot });
