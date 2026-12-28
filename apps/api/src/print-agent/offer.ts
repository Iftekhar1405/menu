import type { PrintReceiptStatus } from "@prisma/client";

/**
 * Older than this, a ticket prints only when somebody asks for it. Asking is
 * good for as long: a printer mended on Monday must not print what somebody
 * wanted on Saturday night.
 */
const WINDOW_MS = 30 * 60_000;

/**
 * How many copies that may have come out before it stops by itself. A printer
 * that prints and then hangs up leaves every copy in doubt, and would
 * otherwise be sent another each minute.
 */
const MAX_DOUBTFUL = 2;

/**
 * - waiting: print it now
 * - missed:  too old to print by itself
 * - failed:  will not print until somebody asks
 * - busy:    this machine has it and has not said what came of it
 * - held:    a void whose KOT has not printed, and may yet carry it
 * - settled: nothing to do
 */
export type Offer = "waiting" | "missed" | "failed" | "busy" | "held" | "settled";

export interface OfferInput {
  type: "kot" | "void" | "bill";
  at: Date;
  now: Date;
  stationCreatedAt: Date;
  /** This machine's, for this ticket. */
  receipts: { attempt: number; status: PrintReceiptStatus; retryable: boolean }[];
  /** When somebody pressed Print again, if nothing has come out since. */
  requestedAt: Date | null;
  /** For a void, its round's KOT and what this machine did with it. */
  kot: {
    at: Date;
    receipts: { status: PrintReceiptStatus }[];
    requestedAt: Date | null;
    /** When somebody said the kitchen knows of it, whatever the printer did. */
    dismissedAt: Date | null;
  } | null;
}

/** What one machine should do about one ticket. The order of the rules matters. */
export function offerFor(i: OfferInput): Offer {
  const recent = (d: Date) => i.now.getTime() - d.getTime() < WINDOW_MS;
  const requested = i.requestedAt !== null && recent(i.requestedAt);

  // A machine added today must not print this morning.
  if (i.at < i.stationCreatedAt && !requested) return "settled";

  const latest = i.receipts.reduce<OfferInput["receipts"][number] | null>(
    (a, b) => (a && a.attempt > b.attempt ? a : b),
    null,
  );
  if (latest?.status === "claimed" || latest?.status === "queued") return "busy";

  if (i.type === "void" && i.kot && i.kot.at >= i.stationCreatedAt) {
    const kitchenMayHaveIt = i.kot.receipts.some(
      (r) => r.status === "printed" || r.status === "uncertain",
    );
    // Told by mouth, before this was cancelled and without a KOT on its way
    // that could say so.
    const told = i.kot.dismissedAt;
    const heardOfIt =
      told !== null && i.at > told && !(i.kot.requestedAt && i.kot.requestedAt > told);
    if (!kitchenMayHaveIt && !heardOfIt) return "held";
  }

  if (requested) return "waiting";
  if (latest?.status === "printed" || latest?.status === "skipped") return "settled";
  if (latest?.status === "failed" && !latest.retryable) return "failed";
  if (latest?.status === "uncertain") {
    const doubtful = i.receipts.filter((r) => r.status === "uncertain").length;
    if (doubtful >= MAX_DOUBTFUL) return "failed";
  }
  return recent(i.at) ? "waiting" : "missed";
}
