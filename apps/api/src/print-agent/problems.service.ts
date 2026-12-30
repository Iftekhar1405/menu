import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrintProblem, PrintProblemsResponse, PrintRequestInput } from "@menu/shared";
import { BusinessesService } from "../businesses/businesses.service";
import { NotificationsService } from "../notifications/notifications.service";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../prisma/tenant-context";
import { fromFunction } from "../printing/pg-errors";
import { LOOK_BACK_HOURS, askedAgain, loadTickets, numberOn, type Job } from "./tickets";

/** Long enough for a healthy printer, short enough that nobody has gone to look. */
const LATE_MS = 60_000;

/** The board's side of printing: what did not come out, and what to do about it. */
@Injectable()
export class ProblemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessesService,
    private readonly tenant: TenantContext,
    private readonly notifications: NotificationsService,
  ) {}

  async list(userId: string, businessId: string): Promise<PrintProblemsResponse> {
    const { role } = await this.businesses.assertAccess(userId, businessId, { allow: ["owner", "kitchen"] });
    const machines = await this.machines(businessId);
    // Every open board asks this every few seconds, and most shops have none.
    if (machines.length === 0) return { machines: 0, problems: [] };

    const byMachine = await loadTickets(this.prisma.db, businessId, machines, Prisma.sql`
      SELECT r.id FROM order_events r
       WHERE r.business_id = ${businessId}::uuid
         AND r.at > now() - make_interval(hours => ${LOOK_BACK_HOURS}::int)`);
    const dismissed = new Map(
      (
        await this.prisma.db.printDismissal.findMany({
          where: { businessId, at: { gt: new Date(Date.now() - LOOK_BACK_HOURS * 3_600_000) } },
        })
      ).map((d) => [d.eventId, d.at]),
    );

    const problems = new Map<bigint, PrintProblem>();
    for (const m of machines) {
      for (const j of byMachine.get(m.id)!) {
        if (!isLate(j)) continue;
        // The kitchen has nothing to do with bills.
        if (j.ticket.type === "bill" && role === "kitchen") continue;
        const hidden = dismissed.get(j.eventId);
        if (hidden && !(j.requestedAt && j.requestedAt > hidden)) continue;
        const { tableLabel, token } = j.ticket.contents;
        const p = problems.get(j.eventId) ?? {
          eventId: j.eventId.toString(),
          type: j.ticket.type,
          at: j.at.toISOString(),
          orderId: j.orderId,
          roundId: j.roundId,
          tableLabel,
          token,
          kotNumber: numberOn(j.ticket),
          machines: [],
        };
        p.machines.push({
          id: m.id,
          name: m.name,
          error: j.receipts.at(-1)?.error ?? null,
          asked: j.offer !== "missed" && askedAgain(j),
        });
        problems.set(j.eventId, p);
      }
    }
    return {
      machines: machines.length,
      problems: [...problems.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, p]) => p),
    };
  }

  /**
   * From a warning, to the machines it did not print on. By its round, which
   * is somebody wanting a copy, to every machine: the paper that was lost is
   * the one that did print.
   */
  async printAgain(
    userId: string,
    businessId: string,
    body: PrintRequestInput,
  ): Promise<{ machines: number }> {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner", "kitchen"] });
    const machines = await this.machines(businessId);
    if (machines.length === 0) throw new ConflictException("No printer PC is set up");

    const byMachine = await loadTickets(
      this.prisma.db,
      businessId,
      machines,
      "eventId" in body
        ? Prisma.sql`SELECT ${BigInt(body.eventId)}::bigint`
        : Prisma.sql`SELECT r.id FROM order_events r WHERE r.round_id = ${body.roundId}::uuid AND r.data ? 'kot'`,
    );
    // A bill is on one machine's list only, a KOT on every one's.
    const theirs = machines.flatMap((m) => {
      // The latest, where staff changed the round and sent a second KOT.
      const j = byMachine.get(m.id)!.at(-1);
      return j ? [{ id: m.id, j }] : [];
    });
    const eventId = theirs[0]?.j.eventId;
    if (eventId === undefined) throw new NotFoundException("Ticket not found");

    const without = theirs.filter(({ j }) => UNPRINTED.has(j.offer) && !cameOut(j));
    const asked = "eventId" in body && without.length > 0 ? without : theirs;
    for (const m of asked) {
      await fromFunction(() =>
        this.prisma.db.$queryRaw`
          SELECT id FROM request_print(${businessId}::uuid, ${m.id}::uuid, ${eventId}::bigint)`,
      );
    }
    await this.tenant.afterCommit(() => this.notifications.announceReachedKitchen(businessId));
    return { machines: asked.length };
  }

  async dismiss(userId: string, businessId: string, eventId: string): Promise<void> {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner", "kitchen"] });
    if (!/^\d{1,18}$/.test(eventId)) throw new NotFoundException("Ticket not found");
    await fromFunction(() =>
      this.prisma.db.$queryRaw`
        SELECT id FROM dismiss_print_problem(${businessId}::uuid, ${BigInt(eventId)}::bigint)`,
    );
  }

  private machines(businessId: string) {
    return this.prisma.db.printStation.findMany({
      // Without a platform it was a browser tab, not a machine with the app.
      where: { businessId, revokedAt: null, platform: { not: null } },
      select: { id: true, name: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
  }
}

const UNPRINTED = new Set<Job["offer"]>(["waiting", "missed", "failed", "busy"]);
const cameOut = (j: Job) => j.receipts.some((r) => r.status === "printed");

/** A copy asked for on top of one that printed is late from when it was asked for. */
function isLate(j: Job): boolean {
  if (!UNPRINTED.has(j.offer)) return false;
  const since = cameOut(j) ? j.requestedAt : j.at;
  return since !== null && j.now.getTime() - since.getTime() >= LATE_MS;
}
