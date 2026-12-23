import { Injectable, Logger } from "@nestjs/common";
import { PrismaService, TxClient, tenantStorage } from "./prisma.service";

/**
 * Runs a unit of work inside a transaction whose connection carries
 * `app.current_user_id`, which is the value every RLS policy checks.
 *
 * This is the second of the two isolation layers. The first is the scoped
 * repository, where `businessId` can only come from an ownership check. If a
 * service ever forgets that check, these policies still refuse the rows —
 * the application bug becomes an empty result rather than a data leak.
 */
/**
 * How long a request's transaction may stay open.
 *
 * Prisma's default is 5s, which was ample against a database on localhost and
 * is not against a hosted one. Every query in a request is a round trip, and
 * at a few hundred milliseconds each an ordinary menu-item write — ownership
 * check, category check, insert, replace variants, replace photos, touch,
 * read back — spends most of that budget on the network alone.
 *
 * Raising the ceiling is the fix for the symptom. The fix for the cause is
 * fewer round trips, or a database that is not ~400ms away; see the
 * connection notes in prisma/schema.prisma.
 */
export const TENANT_TX_TIMEOUT_MS = 20_000;

/** Waiting for a free connection is also a round trip away. Default is 2s. */
export const TENANT_TX_MAX_WAIT_MS = 10_000;

@Injectable()
export class TenantContext {
  private readonly logger = new Logger(TenantContext.name);

  constructor(private readonly prisma: PrismaService) {}

  async withTenant<T>(userId: string, fn: (tx: TxClient) => Promise<T>): Promise<T> {
    const afterCommit: (() => Promise<void>)[] = [];
    const result = await this.prisma.$transaction(
      async (tx) => {
        // set_config takes bind parameters; `SET LOCAL` does not. Using it
        // keeps the user id out of the SQL string entirely.
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}::text, true)`;
        return tenantStorage.run({ tx, userId, afterCommit }, () => fn(tx));
      },
      { timeout: TENANT_TX_TIMEOUT_MS, maxWait: TENANT_TX_MAX_WAIT_MS },
    );

    // Awaited, not left running: a serverless instance can be frozen the
    // moment its response is written.
    for (const later of afterCommit) {
      try {
        await later();
      } catch (err) {
        // The work is saved. Whatever this was, it cannot undo that.
        this.logger.error(`After-commit work failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return result;
  }

  /**
   * Runs `fn` once the current request's transaction is saved.
   *
   * For telling anyone else to come and look. Told any earlier, a listener
   * quick enough to ask before the commit is shown the old state, and then
   * waits out a whole poll for what it was just told about. Outside a
   * request's transaction there is nothing to wait for, so it runs at once.
   */
  async afterCommit(fn: () => Promise<void>): Promise<void> {
    const store = tenantStorage.getStore();
    if (store) store.afterCommit.push(fn);
    else await fn();
  }

  /**
   * For work that legitimately has no tenant: the public menu payload, the
   * seed script, health checks. Named so that reaching for it is a visible
   * decision in review rather than an accident.
   */
  async withoutTenant<T>(fn: (client: PrismaService) => Promise<T>): Promise<T> {
    return fn(this.prisma);
  }
}
