import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { APP_URL } from "../print-agent/venue.testutil";
import { PrismaService } from "./prisma.service";
import { TenantContext } from "./tenant-context";

/** Against a real transaction: "after commit" means nothing to a mock. */
const USER = "00000000-0000-4000-8000-000000000001";
let prisma: PrismaService;
let tenant: TenantContext;
beforeAll(async () => {
  process.env.APP_DATABASE_URL = APP_URL;
  prisma = new PrismaService();
  tenant = new TenantContext(prisma);
  await prisma.$connect();
});
afterAll(() => prisma.$disconnect());

/** The user id is set for the transaction only, so its absence means it is over. */
const insideTransaction = async () => {
  const [row] = await prisma.db.$queryRaw<{ id: string | null }[]>`
    SELECT NULLIF(current_setting('app.current_user_id', true), '') AS id`;
  return row!.id === USER;
};

describe("afterCommit", () => {
  it("runs once the transaction is over, and before the caller gets its answer", async () => {
    const log: string[] = [];
    const answer = await tenant.withTenant(USER, async () => {
      await tenant.afterCommit(async () => {
        log.push(`callback inside=${await insideTransaction()}`);
      });
      log.push(`work inside=${await insideTransaction()}`);
      return "answer";
    });
    expect(log).toEqual(["work inside=true", "callback inside=false"]);
    expect(answer).toBe("answer");
  });

  it("runs nothing when the work is rolled back", async () => {
    const fn = vi.fn();
    await expect(
      tenant.withTenant(USER, async () => {
        await tenant.afterCommit(fn);
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(fn).not.toHaveBeenCalled();
  });

  it("does not let one failure reach the caller or stop the next", async () => {
    const quiet = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const next = vi.fn().mockResolvedValue(undefined);
    await expect(
      tenant.withTenant(USER, async () => {
        await tenant.afterCommit(async () => { throw new Error("ping failed"); });
        await tenant.afterCommit(next);
        return 1;
      }),
    ).resolves.toBe(1);
    expect(next).toHaveBeenCalledOnce();
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it("runs at once where there is no transaction to wait for", async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    await tenant.afterCommit(fn);
    expect(fn).toHaveBeenCalledOnce();
  });
});
