import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type PrintReceiptStatus } from "@prisma/client";
import {
  applyVoids,
  encodeKotPaper,
  printableTicket,
  type ClaimResponse,
  type JobRow,
  type JobsResponse,
  type KotLabel,
  type KotPaper,
  type PaperWidth,
  type PrintableTicket,
  type PrinterInput,
  type PrinterState,
  type ResultBody,
} from "@menu/shared";
import { loadEnv, usesRealtime } from "../config/env";
import { businessChannel } from "../notifications/channel-name";
import { PrismaService } from "../prisma/prisma.service";
import { fromFunction } from "../printing/pg-errors";
import type { Device } from "./device.guard";
import { drawLine } from "./line-raster";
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
  label: string;
  claimedAt: Date;
}

/** One ticket, and everything that decides what this machine does about it. */
export interface Job {
  eventId: bigint;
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

    const jobs = await this.load(device, Prisma.sql`
      SELECT r.id FROM order_events r
       WHERE r.business_id = ${device.businessId}::uuid
         AND r.at > now() - make_interval(hours => ${LOOK_BACK_HOURS}::int)
      UNION
      SELECT q.event_id FROM print_requests q
       WHERE q.station_id = ${device.stationId}::uuid AND q.fulfilled_at IS NULL
         AND q.created_at > now() - make_interval(hours => ${LOOK_BACK_HOURS}::int)`);
    const rows = (offer: Offer) => jobs.filter((j) => j.offer === offer).map(toRow);
    return {
      now: new Date().toISOString(),
      waiting: rows("waiting"),
      missed: rows("missed"),
      failed: rows("failed"),
      unreported: rows("busy"),
      realtime: this.realtime(device.businessId),
      minAppVersion: MIN_APP_VERSION,
    };
  }

  /**
   * Takes a ticket for this machine and hands back its paper.
   *
   * Asked again before it has said what came of the first, a machine is
   * given the same one: the reply may have been lost on its way.
   */
  async claim(device: Device, eventId: string): Promise<ClaimResponse> {
    // One claim at a time per machine. A second waits here and then finds the
    // first's receipt, where racing to the unique index would abort its
    // whole transaction.
    await this.prisma.db.$executeRaw`
      SELECT 1 FROM print_stations
       WHERE id = ${device.stationId}::uuid AND business_id = ${device.businessId}::uuid
       FOR UPDATE`;
    const { width } = await this.printer(device);

    // The whole round: a KOT needs its voids, and a void its KOT.
    const round = await this.load(device, Prisma.sql`
      SELECT s.id FROM order_events s
       WHERE s.round_id = (SELECT t.round_id FROM order_events t WHERE t.id = ${BigInt(eventId)})`);
    const job = round.find((j) => j.eventId.toString() === eventId);
    if (!job) throw new NotFoundException("Ticket not found");

    const open = job.offer === "busy" ? job.receipts.at(-1)! : null;
    if (!open && job.offer !== "waiting") {
      throw new ConflictException("That ticket is not waiting to print");
    }

    const label = open ? (open.label as KotLabel) : labelFor(job.receipts);
    const voids = round.filter((j) => j.ticket.type === "void");
    let paper: KotPaper;
    if (job.ticket.type === "void") {
      paper = { kind: "void", contents: job.ticket.contents, label };
    } else {
      const { remaining, cancelled } = applyVoids(
        job.ticket.contents,
        // Handing over a claim again, only what was on it the first time.
        voids.filter((j) => !open || wasOn(j, open)).map((j) => j.ticket.contents),
      );
      if (!open) {
        // Voids nobody has printed because this KOT was still to come. They
        // are on it now, or gone with it.
        for (const j of voids) if (j.offer === "held") await this.take(device, j, "skipped", "none");
        if (remaining.length === 0 && label === "none") {
          await this.take(device, job, "skipped", "none");
          await this.closeRequests(device, job.eventId);
          return { skipped: true };
        }
      }
      paper = { kind: "kot", contents: { ...job.ticket.contents, items: remaining }, label, cancelled };
    }

    const receipt = open ?? (await this.take(device, job, "claimed", label));
    return {
      receiptId: receipt.id.toString(),
      attempt: receipt.attempt,
      bytes: toBase64(encodeKotPaper({ ...paper, now: job.now.toISOString() }, width, drawLine)),
    };
  }

  async report(device: Device, receiptId: string, body: ResultBody): Promise<void> {
    const receipt = /^\d{1,18}$/.test(receiptId)
      ? await this.prisma.db.printReceipt.findFirst({
          where: { id: BigInt(receiptId), stationId: device.stationId, businessId: device.businessId },
        })
      : null;
    if (!receipt) throw new NotFoundException("Receipt not found");
    // Said twice because the first answer's reply was lost.
    if (receipt.status === body.status) return;

    const retryable = body.retryable ?? true;
    const { count } = await this.prisma.db.printReceipt.updateMany({
      where: { id: receipt.id, status: { in: ["claimed", "queued"] } },
      data: {
        status: body.status,
        retryable,
        error: body.error ?? null,
        printedAt: body.status === "printed" ? new Date() : null,
      },
    });
    if (count === 0) throw new ConflictException(`That ticket is already ${receipt.status}`);

    if (body.status === "printed") {
      await this.closeRequests(device, receipt.eventId);
    } else if (body.status === "uncertain" || (body.status === "failed" && !retryable)) {
      // This attempt was the answer to whatever was asked before it, or the
      // machine would go on printing doubtful copies until told to stop.
      // Somebody who pressed during it was asking for another.
      await this.closeRequests(device, receipt.eventId, receipt.claimedAt);
    }
    await this.prisma.db.printStation.updateMany({
      where: { id: device.stationId, businessId: device.businessId },
      data: { printerError: body.status === "printed" ? null : (body.error ?? null) },
    });
  }

  /** Another attempt at the same ticket. Pressing twice asks once. */
  async printAgain(device: Device, eventId: string): Promise<void> {
    await fromFunction(() =>
      this.prisma.db.$queryRaw`
        SELECT id FROM request_print(
          ${device.businessId}::uuid, ${device.stationId}::uuid, ${BigInt(eventId)}::bigint)`,
    );
  }

  async setPrinter(device: Device, p: PrinterInput): Promise<void> {
    await fromFunction(() =>
      this.prisma.db.$queryRaw`
        SELECT id FROM attach_station_output(
          ${device.businessId}::uuid, ${device.stationId}::uuid, 'kitchen'::"PrintJob",
          ${p.name}, ${p.transport === "network" ? p.address : p.name},
          ${p.transport}::"PrintTransport", ${p.paperWidth}::smallint)`,
    );
  }

  async test(device: Device): Promise<{ bytes: string }> {
    const { width, stationName, businessName } = await this.printer(device);
    return {
      bytes: toBase64(encodeKotPaper({ kind: "test", businessName, stationName }, width, drawLine)),
    };
  }

  private async printer(device: Device) {
    const station = await this.prisma.db.printStation.findFirstOrThrow({
      where: { id: device.stationId, businessId: device.businessId },
      select: {
        name: true,
        business: { select: { name: true } },
        outputs: { where: { job: "kitchen" }, select: { paperWidth: true } },
      },
    });
    const output = station.outputs[0];
    if (!output) throw new ConflictException("Choose a printer first");
    return {
      width: output.paperWidth as PaperWidth,
      stationName: station.name,
      businessName: station.business.name,
    };
  }

  private take(device: Device, job: Job, status: "claimed" | "skipped", label: KotLabel) {
    return this.prisma.db.printReceipt.create({
      data: {
        businessId: device.businessId,
        stationId: device.stationId,
        eventId: job.eventId,
        job: "kitchen",
        attempt: (job.receipts.at(-1)?.attempt ?? 0) + 1,
        status,
        label,
      },
    });
  }

  private async closeRequests(device: Device, eventId: bigint, madeBy?: Date): Promise<void> {
    await this.prisma.db.printRequest.updateMany({
      where: {
        stationId: device.stationId,
        businessId: device.businessId,
        eventId,
        fulfilledAt: null,
        ...(madeBy ? { createdAt: { lte: madeBy } } : {}),
      },
      data: { fulfilledAt: new Date() },
    });
  }

  /**
   * The tickets among some events, with what this machine did about each.
   *
   * RLS lets a machine see every business its owner has, so each query names
   * the business itself.
   */
  private async load(device: Device, which: Prisma.Sql): Promise<Job[]> {
    const { businessId, stationId } = device;
    const station = await this.prisma.db.printStation.findFirstOrThrow({
      where: { id: stationId, businessId },
      select: { createdAt: true },
    });

    // A void comes with its round's KOT, which decides whether it prints on
    // its own. One round fires one KOT.
    const events = await this.prisma.db.$queryRaw<
      {
        id: bigint; kind: string; data: unknown; at: Date;
        requestedAt: Date | null; kotId: bigint | null; kotAt: Date | null; now: Date;
      }[]
    >`
      SELECT e.id, e.kind, e.data, e.at, now() AS now,
             k.id AS "kotId", k.at AS "kotAt",
             (SELECT q.created_at FROM print_requests q
               WHERE q.station_id = ${stationId}::uuid AND q.event_id = e.id
                 AND q.fulfilled_at IS NULL) AS "requestedAt"
      FROM order_events e
      LEFT JOIN LATERAL (
        SELECT f.id, f.at FROM order_events f
         WHERE e.data ? 'void' AND f.round_id = e.round_id AND f.data ? 'kot'
         ORDER BY f.id LIMIT 1
      ) k ON true
      WHERE e.business_id = ${businessId}::uuid
        AND e.id IN (${which})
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
        requestedAt: e.requestedAt,
        kot: e.kotId !== null && e.kotAt ? { at: e.kotAt, receipts: receipts.get(e.kotId) ?? [] } : null,
      });
      return [{ eventId: e.id, at: e.at, now: e.now, ticket, offer, requestedAt: e.requestedAt, receipts: mine }];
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

/** Whether an earlier copy came out, or may have. Coming out for sure wins. */
function labelFor(receipts: Receipt[]): KotLabel {
  if (receipts.some((r) => r.status === "printed")) return "reprint";
  if (receipts.some((r) => r.status === "uncertain")) return "duplicate";
  return "none";
}

/** Whether this void was on the paper that claim was given. */
function wasOn(j: Job, claim: Receipt): boolean {
  return j.at <= claim.claimedAt || j.receipts.some((r) => r.status === "skipped");
}

const toBase64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

function toRow(j: Job): JobRow {
  const { tableLabel, token, kotNumber } = j.ticket.contents;
  const latest = j.receipts.at(-1);
  return {
    eventId: j.eventId.toString(),
    type: j.ticket.type,
    at: j.at.toISOString(),
    tableLabel,
    token,
    kotNumber,
    error: latest?.error ?? null,
    askedAgain: j.requestedAt !== null && (!latest || j.requestedAt > latest.claimedAt),
  };
}
