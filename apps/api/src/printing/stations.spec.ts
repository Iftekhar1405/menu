import { describe, expect, it, vi } from "vitest";
import { GoneException, NotFoundException } from "@nestjs/common";
import { StationsService } from "./stations.service";

/** The service against a fake Prisma, because what is being tested is the decisions, not the SQL. */
function makeDeps() {
  const station = {
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    findMany: vi.fn(),
  };
  const prisma = { db: { printStation: station } };
  const businesses = {
    assertAccess: vi.fn().mockResolvedValue({ business: { id: "b1" }, role: "owner" }),
  };
  return { svc: new StationsService(prisma as never, businesses as never), station, businesses };
}

describe("StationsService.rename", () => {
  it("answers 410 for a removed machine and 404 for one of another business", async () => {
    const { svc, station } = makeDeps();
    station.findFirst.mockResolvedValue({ revokedAt: new Date() });
    await expect(svc.rename("u1", "b1", "s1", "Bar")).rejects.toBeInstanceOf(GoneException);
    station.findFirst.mockResolvedValue(null);
    await expect(svc.rename("u1", "b1", "s1", "Bar")).rejects.toBeInstanceOf(NotFoundException);
    expect(station.update).not.toHaveBeenCalled();
  });
});

describe("StationsService.revoke", () => {
  it("revokes only within the business named in the URL", async () => {
    // RLS does not object when an owner's two venues both belong to them —
    // only the URL's :bid says which shop this request is about.
    const { svc, station } = makeDeps();
    await svc.revoke("u1", "b1", "s1");
    expect(station.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s1", businessId: "b1" } }),
    );
  });

  it("404s when the pairing matches nothing", async () => {
    // Venue A's :bid paired with venue B's station id: the owner reaches
    // both, so RLS allows the update, but it should touch nothing here.
    const { svc, station } = makeDeps();
    station.updateMany.mockResolvedValue({ count: 0 });
    return expect(svc.revoke("u1", "b1", "s1")).rejects.toBeInstanceOf(NotFoundException);
  });
});
