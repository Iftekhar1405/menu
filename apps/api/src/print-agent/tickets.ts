import { Prisma, type PrintReceiptStatus } from "@prisma/client";
import { printableTicket, type PrintableTicket } from "@menu/shared";
import type { PrismaService } from "../prisma/prisma.service";
import { offerFor, type Offer } from "./offer";

/** How far back the lists look without being asked. A shift, not a history. */
export const LOOK_BACK_HOURS = 16;

export interface Receipt {
  id: bigint;
  eventId: bigint;
  attempt: number;
  status: PrintReceiptStatus;
  retryable: boolean;
  error: string | null;
  label: string;
  claimedAt: Date;
}

/** One ticket, and everything that decides what this machine does about it. */
export interface Job {
  eventId: bigint;
  orderId: string;
  roundId: string | null;
  /** For a void, the KOT it was taken off: the round's latest before it. */
  kotId: bigint | null;
  at: Date;
  /** The database's clock, the only one that counts. */
  now: Date;
  ticket: PrintableTicket;
  offer: Offer;
  /** When somebody last pressed Print again, if that is still to be done. */
  requestedAt: Date | null;
  /** This machine's, oldest first. */
  receipts: Receipt[];
}

/**
 * The tickets among some events, with what each machine did about each.
 *
 * RLS lets a caller see every business its owner has, so each query names
 * the business itself.
 */
export async function loadTickets(
  db: PrismaService["db"],
  businessId: string,
  stations: { id: string; createdAt: Date }[],
  which: Prisma.Sql,
): Promise<Map<string, Job[]>> {
  // A void comes with its round's KOT, which decides whether it prints on
  // its own. A round changed by staff may have had a second KOT, and that one
  // was already without whatever had been cancelled before it.
  const events = await db.$queryRaw<
    {
      id: bigint; orderId: string; roundId: string | null; kind: string; data: unknown;
      at: Date; kotId: bigint | null; kotAt: Date | null; now: Date;
    }[]
  >`
    SELECT e.id, e.order_id AS "orderId", e.round_id AS "roundId", e.kind, e.data, e.at,
           now() AS now, k.id AS "kotId", k.at AS "kotAt"
    FROM order_events e
    LEFT JOIN LATERAL (
      SELECT f.id, f.at FROM order_events f
       WHERE e.data ? 'void' AND f.round_id = e.round_id AND f.data ? 'kot' AND f.id < e.id
       ORDER BY f.id DESC LIMIT 1
    ) k ON true
    WHERE e.business_id = ${businessId}::uuid
      AND e.id IN (${which})
      AND (e.data ? 'kot' OR e.data ? 'void' OR e.data ? 'bill')
    ORDER BY e.id`;
  if (events.length === 0) return new Map(stations.map((m) => [m.id, []]));

  const stationId = { in: stations.map((m) => m.id) };
  const key = (station: string, event: bigint) => `${station}/${event}`;
  const receipts = new Map<string, Receipt[]>();
  for (const r of await db.printReceipt.findMany({
    where: {
      businessId,
      stationId,
      job: { in: ["kitchen", "bill"] },
      eventId: { in: events.flatMap((e) => (e.kotId === null ? [e.id] : [e.id, e.kotId])) },
    },
    orderBy: { attempt: "asc" },
  })) {
    const k = key(r.stationId, r.eventId);
    receipts.set(k, [...(receipts.get(k) ?? []), r]);
  }
  const kotIds = events.flatMap((e) => (e.kotId === null ? [] : [e.kotId]));
  const dismissed = new Map(
    kotIds.length === 0
      ? []
      : (await db.printDismissal.findMany({ where: { businessId, eventId: { in: kotIds } } })).map(
          (x) => [x.eventId, x.at] as const,
        ),
  );
  const requests = new Map(
    (
      await db.printRequest.findMany({
        where: { businessId, stationId, fulfilledAt: null, eventId: { in: [...events.map((e) => e.id), ...kotIds] } },
      })
    ).map((q) => [key(q.stationId, q.eventId), q.createdAt]),
  );

  const jobsOf = (station: { id: string; createdAt: Date }) =>
    events.flatMap((e): Job[] => {
      const ticket = printableTicket(e);
      if (!ticket) return [];
      // Every machine prints every KOT. A bill is for the one it was sent to.
      if (ticket.type === "bill" && ticket.contents.stationId !== station.id) return [];
      const mine = receipts.get(key(station.id, e.id)) ?? [];
      const requestedAt = requests.get(key(station.id, e.id)) ?? null;
      const offer = offerFor({
        type: ticket.type,
        at: e.at,
        now: e.now,
        stationCreatedAt: station.createdAt,
        receipts: mine,
        requestedAt,
        kot:
          e.kotId !== null && e.kotAt
            ? {
                at: e.kotAt,
                receipts: receipts.get(key(station.id, e.kotId)) ?? [],
                requestedAt: requests.get(key(station.id, e.kotId)) ?? null,
                dismissedAt: dismissed.get(e.kotId) ?? null,
              }
            : null,
      });
      return [{
        eventId: e.id, orderId: e.orderId, roundId: e.roundId, kotId: e.kotId, at: e.at, now: e.now,
        ticket, offer, requestedAt, receipts: mine,
      }];
    });
  return new Map(stations.map((m) => [m.id, jobsOf(m)]));
}

/** Pressed since this machine last took the ticket, and so still to be done. */
export function askedAgain(j: Job): boolean {
  const latest = j.receipts.at(-1);
  return j.requestedAt !== null && (!latest || j.requestedAt > latest.claimedAt);
}

/** The number a person would call it by. */
export function numberOn(t: PrintableTicket): number {
  return t.type === "bill" ? t.contents.billNumber : t.contents.kotNumber;
}
