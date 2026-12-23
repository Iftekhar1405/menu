import { z } from "zod";

/** A KOT or cancellation the kitchen may not have on paper. */
export interface PrintProblem {
  /** order_events.id, as a string: it is a bigint. */
  eventId: string;
  type: "kot" | "void";
  at: string;
  orderId: string;
  roundId: string | null;
  tableLabel: string;
  token: number;
  kotNumber: number;
  /** The machines it did not print on, and none that it did. */
  machines: {
    id: string;
    name: string;
    error: string | null;
    /** Somebody pressed Print again, and this machine has yet to answer. */
    asked: boolean;
  }[];
}

export interface PrintProblemsResponse {
  /** How many printer PCs the shop has. With none, paper is not its concern. */
  machines: number;
  /** Oldest first. */
  problems: PrintProblem[];
}

/** One ticket, or whatever KOT a round fired. */
export const printRequestSchema = z.union([
  z.object({ eventId: z.string().regex(/^\d{1,18}$/) }).strict(),
  z.object({ roundId: z.string().uuid() }).strict(),
]);
export type PrintRequestInput = z.infer<typeof printRequestSchema>;
