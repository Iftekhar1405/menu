import { GoneException, Injectable, NotFoundException } from "@nestjs/common";
import { BusinessesService } from "../businesses/businesses.service";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class StationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessesService,
  ) {}

  async list(userId: string, businessId: string) {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner", "kitchen"] });
    return this.prisma.db.printStation.findMany({
      // Without a platform it was a browser tab, from before there was an app.
      where: { businessId, revokedAt: null, platform: { not: null } },
      include: { outputs: true },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * A machine of another business is 404: that it exists is not something a
   * stranger needs confirmed. A removed one is 410.
   */
  async rename(userId: string, businessId: string, stationId: string, name: string) {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner", "kitchen"] });
    const station = await this.prisma.db.printStation.findFirst({
      where: { id: stationId, businessId },
      select: { revokedAt: true },
    });
    if (!station) throw new NotFoundException("Printer PC not found");
    if (station.revokedAt) throw new GoneException("This machine was removed");
    return this.prisma.db.printStation.update({ where: { id: stationId }, data: { name } });
  }

  /** Bills come out here from now on, and nowhere else. */
  async printBillsOn(userId: string, businessId: string, stationId: string): Promise<void> {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner"] });
    const station = await this.prisma.db.printStation.findFirst({
      where: { id: stationId, businessId, revokedAt: null },
      select: { id: true },
    });
    if (!station) throw new NotFoundException("Printer PC not found");
    // The old one first: the database allows one at a time.
    await this.prisma.db.printStation.updateMany({
      where: { businessId, printsBills: true, id: { not: stationId } },
      data: { printsBills: false },
    });
    await this.prisma.db.printStation.update({
      where: { id: stationId },
      data: { printsBills: true },
    });
  }

  /**
   * Revoked, not deleted: the receipts pointing at it are the record.
   *
   * Scoped to `businessId` as well as `stationId` — RLS alone does not
   * object to the mismatch when an owner has two venues: a station id from
   * venue B against venue A's `:bid` in the URL is still a row that owner
   * may write. Without this, that pairing silently revokes a machine in a
   * shop nobody asked about, and nothing tells the caller why.
   */
  async revoke(userId: string, businessId: string, stationId: string) {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner"] });
    const { count } = await this.prisma.db.printStation.updateMany({
      where: { id: stationId, businessId },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException("Station not found");
  }
}
