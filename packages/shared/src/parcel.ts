import { z } from "zod";
import { staffOrderSchema } from "./quantity";

/** What every parcel is called where a table's name would be, bills included. */
export const PARCEL_LABEL = "Parcel";

/** "Table 4", or "Parcel" as it is: nobody sits at a table called Parcel. */
export const placeName = (label: string): string =>
  /^parcel\b/i.test(label.trim()) ? label.trim() : `Table ${label}`;

const customerFields = {
  customerName: z.string().trim().max(60, "Keep the name under 60 characters").nullish(),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d][\d\s-]{0,19}$|^$/, "Enter a phone number")
    .nullish(),
};

export const parcelCustomerSchema = z.object(customerFields);
export type ParcelCustomer = z.infer<typeof parcelCustomerSchema>;

export const parcelOrderSchema = staffOrderSchema.extend(customerFields);
export type ParcelOrderInput = z.infer<typeof parcelOrderSchema>;
