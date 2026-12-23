import type { PrintReceiptStatus } from "@prisma/client";

/** Older than this, a ticket prints only when somebody asks for it. */
const WINDOW_MS = 30 * 60_000;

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
  type: "kot" | "void";
  at: Date;
  now: Date;
  stationCreatedAt: Date;
  /** This machine's, for this ticket. */
  receipts: { attempt: number; status: PrintReceiptStatus; retryable: boolean }[];
  /** Somebody pressed Print again and nothing has come out since. */
  requested: boolean;
  /** For a void, its round's KOT and what this machine did with it. */
  kot: { at: Date; receipts: { status: PrintReceiptStatus }[] } | null;
}

/** What one machine should do about one ticket. The order of the rules matters. */
export function offerFor(i: OfferInput): Offer {
  // A machine added today must not print this morning.
  if (i.at < i.stationCreatedAt && !i.requested) return "settled";

  const latest = i.receipts.reduce<OfferInput["receipts"][number] | null>(
    (a, b) => (a && a.attempt > b.attempt ? a : b),
    null,
  );
  if (latest?.status === "claimed" || latest?.status === "queued") return "busy";

  if (i.type === "void" && i.kot && i.kot.at >= i.stationCreatedAt) {
    const kitchenMayHaveIt = i.kot.receipts.some(
      (r) => r.status === "printed" || r.status === "uncertain",
    );
    if (!kitchenMayHaveIt) return "held";
  }

  if (i.requested) return "waiting";
  if (latest?.status === "printed" || latest?.status === "skipped") return "settled";
  if (latest?.status === "failed" && !latest.retryable) return "failed";
  if (i.now.getTime() - i.at.getTime() >= WINDOW_MS) return "missed";
  return "waiting";
}
