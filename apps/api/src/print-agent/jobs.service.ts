import { Injectable } from "@nestjs/common";
import type { PrintReceiptStatus } from "@prisma/client";
import { printableTicket, type JobRow, type JobsResponse, type PrintableTicket, type PrinterState } from "@menu/shared";
import { loadEnv, usesRealtime } from "../config/env";
import { businessChannel } from "../notifications/channel-name";
import { PrismaService } from "../prisma/prisma.service";
import type { Device } from "./device.guard";
import { offerFor, type Offer } from "./offer";

/** Older apps are told to update. Raise it only when one cannot work at all. */
const MIN_APP_VERSION = "0.1.0";

/** How far back the lists look without being asked. A shift, not a history. */
const LOOK_BACK_HOURS = 16;

/** What the machine said about itself on this request. */
export interface DeviceReport {
  appVersion: string | null;
  printerState: PrinterState | null;
}

interface Receipt {
  id: bigint;
  eventId: bigint;
  attempt: number;
  status: PrintReceiptStatus;
  retryable: boolean;
  error: string | null;
}

/** One ticket, and everything that decides what this machine does about it. */
export interface Job {
  eventId: bigint;
  at: Date;
  roundId: string;
  ticket: PrintableTicket;
  offer: Offer;
  requested: boolean;
  receipts: Receipt[];
}

@Injectable()
export class JobsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(device: Device, report: DeviceReport): Promise<JobsResponse> {
    await this.prisma.db.printStation.update({
      where: { id: device.stationId },
      data: {
        lastSeenAt: new Date(),
        ...(report.appVersion ? { appVersion: report.appVersion } : {}),
        ...(report.printerState ? { printerState: report.printerState } : {}),
      },
    });

    const jobs = await this.load(device);
    const rows = (offer: Offer) => jobs.filter((j) => j.offer === offer).map(toRow);
    return {
      waiting: rows("waiting"),
      missed: rows("missed"),
      failed: rows("failed"),
      unreported: rows("busy"),
      realtime: this.realtime(device.businessId),
      minAppVersion: MIN_APP_VERSION,
    };
  }

  /**
   * Tickets from the last shift, and any older one somebody has asked for.
   *
   * RLS lets a machine see every business its owner has, so each query names
   * the business itself.
   */
  private async load(device: Device): Promise<Job[]> {
    const { businessId, stationId } = device;
    const station = await this.prisma.db.printStation.findFirstOrThrow({
      where: { id: stationId, businessId },
      select: { createdAt: true },
    });

    // A void comes with its round's KOT, which decides whether it prints on
    // its own. One round fires one KOT.
    const events = await this.prisma.db.$queryRaw<
      {
        id: bigint; kind: string; data: unknown; at: Date; roundId: string;
        requested: boolean; kotId: bigint | null; kotAt: Date | null; now: Date;
      }[]
    >`
      SELECT e.id, e.kind, e.data, e.at, e.round_id AS "roundId", now() AS now,
             k.id AS "kotId", k.at AS "kotAt",
             EXISTS (SELECT 1 FROM print_requests q
                      WHERE q.station_id = ${stationId}::uuid AND q.event_id = e.id
                        AND q.fulfilled_at IS NULL) AS requested
      FROM order_events e
      LEFT JOIN LATERAL (
        SELECT f.id, f.at FROM order_events f
         WHERE e.data ? 'void' AND f.round_id = e.round_id AND f.data ? 'kot'
         ORDER BY f.id LIMIT 1
      ) k ON true
      WHERE e.business_id = ${businessId}::uuid
        AND e.id IN (
          SELECT r.id FROM order_events r
           WHERE r.business_id = ${businessId}::uuid
             AND r.at > now() - make_interval(hours => ${LOOK_BACK_HOURS}::int)
          UNION
          SELECT q.event_id FROM print_requests q
           WHERE q.station_id = ${stationId}::uuid AND q.fulfilled_at IS NULL)
        AND (e.data ? 'kot' OR e.data ? 'void')
      ORDER BY e.id`;

    const receipts = new Map<bigint, Receipt[]>();
    for (const r of await this.prisma.db.printReceipt.findMany({
      where: {
        businessId,
        stationId,
        job: "kitchen",
        eventId: { in: events.flatMap((e) => (e.kotId === null ? [e.id] : [e.id, e.kotId])) },
      },
      orderBy: { attempt: "asc" },
    })) {
      receipts.set(r.eventId, [...(receipts.get(r.eventId) ?? []), r]);
    }

    return events.flatMap((e) => {
      const ticket = printableTicket(e);
      if (!ticket) return [];
      const mine = receipts.get(e.id) ?? [];
      const offer = offerFor({
        type: ticket.type,
        at: e.at,
        now: e.now,
        stationCreatedAt: station.createdAt,
        receipts: mine,
        requested: e.requested,
        kot: e.kotId !== null && e.kotAt ? { at: e.kotAt, receipts: receipts.get(e.kotId) ?? [] } : null,
      });
      return [{ eventId: e.id, at: e.at, roundId: e.roundId, ticket, offer, requested: e.requested, receipts: mine }];
    });
  }

  private realtime(businessId: string): JobsResponse["realtime"] {
    const env = loadEnv();
    if (!usesRealtime(env) || !env.SUPABASE_ANON_KEY) return null;
    return {
      url: env.SUPABASE_URL,
      anonKey: env.SUPABASE_ANON_KEY,
      topic: businessChannel(businessId, env.REALTIME_CHANNEL_SECRET),
    };
  }
}

function toRow(j: Job): JobRow {
  const { tableLabel, token, kotNumber } = j.ticket.contents;
  return {
    eventId: j.eventId.toString(),
    type: j.ticket.type,
    at: j.at.toISOString(),
    tableLabel,
    token,
    kotNumber,
    error: j.receipts.at(-1)?.error ?? null,
  };
}
