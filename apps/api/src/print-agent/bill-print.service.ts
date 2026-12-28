import { Injectable } from "@nestjs/common";
import type { BillJob, BillPrintResult } from "@menu/shared";
import { BillingService } from "../billing/billing.service";
import { NotificationsService } from "../notifications/notifications.service";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../prisma/tenant-context";

/** A machine asks for work every thirty seconds at the slowest. */
const OFFLINE_MS = 2 * 60_000;

@Injectable()
export class BillPrintService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly tenant: TenantContext,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Sends an order's bill to the machine that prints bills.
   *
   * Only to one that can print it now. Somebody is standing there waiting to
   * pay, so a printer that is off is answered with the PDF and not with a
   * bill that comes out after they have left.
   */
  async print(userId: string, businessId: string, orderId: string): Promise<BillPrintResult> {
    // Owner only: this is what checks it.
    const bill = await this.billing.generate(userId, businessId, orderId);

    const machines = await this.prisma.db.printStation.findMany({
      where: { businessId, revokedAt: null, platform: { not: null } },
      select: {
        id: true, name: true, lastSeenAt: true, printerState: true, printsBills: true,
        outputs: { where: { job: "kitchen" }, select: { id: true } },
      },
    });
    if (machines.length === 0) return { sentTo: null, why: "no-printer" };
    const to = machines.length === 1 ? machines[0]! : machines.find((m) => m.printsBills);
    if (!to) return { sentTo: null, why: "not-chosen" };

    const awake = to.lastSeenAt !== null && Date.now() - to.lastSeenAt.getTime() < OFFLINE_MS;
    if (!awake || to.outputs.length === 0 || to.printerState === "not-responding") {
      return { sentTo: null, why: "not-ready", machine: to.name };
    }

    const { dailyNumber } = await this.prisma.db.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      select: { dailyNumber: true },
    });
    const job: BillJob = {
      stationId: to.id,
      billNumber: bill.billNumber,
      token: dailyNumber,
      tableLabel: bill.tableLabel,
    };
    await this.prisma.db.orderEvent.create({
      data: { orderId, businessId, kind: "bill.print", data: { bill: { ...job } }, actorId: userId },
    });
    await this.tenant.afterCommit(() => this.notifications.announceReachedKitchen(businessId));
    return { sentTo: to.name };
  }
}
