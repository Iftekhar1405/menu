import "../config/load-dotenv";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import type { OrderStatus } from "@menu/shared";
import { OrdersService } from "../orders/orders.service";
import { TenantContext } from "../prisma/tenant-context";
import { PrismaService } from "../prisma/prisma.service";
import { newToken, sha256 } from "./secrets";

/**
 * A venue in a real database, for the printing specs.
 *
 * Seeded as the admin role; everything under test goes through menu_app, the
 * role the API uses, so policies and grants are exercised too.
 */
export const ADMIN_URL = process.env.DIRECT_URL!;
export const APP_URL = process.env.APP_DATABASE_URL || process.env.DATABASE_URL!;

const digits = (n: number) => Math.floor(Math.random() * 10 ** n).toString().padStart(n, "0");
const hex = () => Math.random().toString(16).slice(2).padEnd(32, "0").slice(0, 32);

export interface Dish { name: string; quantity: number }
export interface Round { id: string; status: string; seq: number; kotNumber: number; items: { id: string; name: string; quantity: number }[] }

export class Venue {
  readonly dishes = new Map<string, string>();
  private constructor(
    readonly admin: Client,
    readonly app: PrismaClient,
    readonly owner: string,
    readonly biz: string,
    private readonly category: string,
    private readonly ownsConnections: boolean,
  ) {}

  static async create(name: string, sameOwnerAs?: Venue): Promise<Venue> {
    const admin = sameOwnerAs?.admin ?? new Client({ connectionString: ADMIN_URL });
    const app = sameOwnerAs?.app ?? new PrismaClient({ datasources: { db: { url: APP_URL } } });
    if (!sameOwnerAs) await admin.connect();
    const owner = sameOwnerAs?.owner ?? (await Venue.user(admin, name));
    // Cancelling is open at every status an owner may choose, for two hours.
    const b = await admin.query(
      `INSERT INTO businesses (id, owner_id, name, public_code, type, currency, cancellation_enabled,
         cancellation_window_mins, cancellation_statuses, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'restaurant', 'INR', true, 120,
         ARRAY['placed','preparing','ready']::"OrderStatus"[], now()) RETURNING id`,
      [owner, name, hex().slice(0, 8).toUpperCase()],
    );
    const biz = b.rows[0].id as string;
    const c = await admin.query(
      `INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'All', 0) RETURNING id`,
      [biz],
    );
    return new Venue(admin, app, owner, biz, c.rows[0].id, !sameOwnerAs);
  }

  static async user(admin: Client, name: string): Promise<string> {
    const u = await admin.query(
      `INSERT INTO users (id, pin_hash, full_name, phone, verified_at, updated_at)
       VALUES (gen_random_uuid(), 'x', $1, $2, now(), now()) RETURNING id`,
      [name, `+9199${digits(8)}`],
    );
    return u.rows[0].id;
  }

  async table(label = "7"): Promise<string> {
    const t = await this.admin.query(
      `INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, $2, $3, 1) RETURNING id`,
      [this.biz, label, hex()],
    );
    return t.rows[0].id;
  }

  /** A paired machine, as if it had been here since yesterday. */
  async machine(name = "Kitchen PC"): Promise<{ id: string; token: string }> {
    const token = newToken();
    const s = await this.admin.query(
      `INSERT INTO print_stations (business_id, name, platform, created_at, updated_at)
       VALUES ($1, $2, 'windows', now() - interval '1 day', now()) RETURNING id`,
      [this.biz, name],
    );
    await this.admin.query("INSERT INTO print_station_tokens (station_id, token_hash) VALUES ($1, $2)", [s.rows[0].id, sha256(token)]);
    return { id: s.rows[0].id, token };
  }

  /** A round the kitchen has been given, and the id of the KOT it fired. */
  async fire(dishes: Dish[], label = "7") {
    const table = await this.table(label);
    const { orderId, round } = await this.place(table, dishes);
    await this.setRound(orderId, round.id, "preparing");
    const kot = (await this.events(orderId)).find((e) => e.kind === "round.preparing")!.id;
    return { table, orderId, round, kot };
  }

  /** Takes dishes off a fired round, and gives the id of the void slip. */
  async take(f: { table: string; orderId: string; round: Round }, name: string, quantity: number): Promise<string> {
    const item = f.round.items.find((i) => i.name === name)!;
    await this.cancel(f.table, [{ orderItemId: item.id, quantity }]);
    return (await this.events(f.orderId)).filter((e) => e.kind === "round.items_cancelled").at(-1)!.id;
  }

  async age(eventId: string, minutes: number): Promise<void> {
    await this.admin.query("UPDATE order_events SET at = now() - make_interval(mins => $2) WHERE id = $1", [eventId, minutes]);
  }

  /** One round, placed the way a diner places it. */
  async place(tableId: string, dishes: Dish[]): Promise<{ orderId: string; round: Round }> {
    const lines = [];
    for (const d of dishes) {
      let id = this.dishes.get(d.name);
      if (!id) {
        const i = await this.admin.query(
          `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, 120.00, true, 0, now()) RETURNING id`,
          [this.biz, this.category, d.name],
        );
        id = i.rows[0].id as string;
        this.dishes.set(d.name, id);
      }
      lines.push({ itemId: id, variantId: null, quantity: d.quantity });
    }
    await this.admin.query(`SELECT place_table_round($1, $2, $3::jsonb)`, [tableId, this.biz, JSON.stringify(lines)]);
    const r = await this.admin.query(
      `SELECT r.id, r.order_id FROM order_rounds r JOIN orders o ON o.id = r.order_id
        WHERE o.table_id = $1 ORDER BY r.placed_at DESC, r.seq DESC LIMIT 1`,
      [tableId],
    );
    return { orderId: r.rows[0].order_id, round: await this.round(r.rows[0].id) };
  }

  async round(id: string): Promise<Round> {
    const r = await this.admin.query(
      `SELECT id, status::text, seq, kot_number AS "kotNumber" FROM order_rounds WHERE id = $1`, [id]);
    const i = await this.admin.query(
      `SELECT id, name_snapshot AS name, quantity FROM order_items WHERE round_id = $1 ORDER BY created_at, id`, [id]);
    return { ...r.rows[0], items: i.rows };
  }

  /** The production write, inside the transaction a request would hold. */
  async setRound(
    orderId: string,
    roundId: string,
    next: OrderStatus,
    beforeCommit: () => Promise<void> = async () => {},
  ): Promise<void> {
    await this.app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${this.owner}::text, true)`;
      await this.orders(tx).setRoundStatus(this.owner, this.biz, orderId, roundId, next);
      await beforeCommit();
    });
  }

  private orders(db: unknown) {
    const quiet = async () => {};
    return new OrdersService(
      { db } as unknown as PrismaService,
      { assertAccess: async () => ({ business: { id: this.biz }, role: "owner" }) } as never,
      { afterCommit: quiet } as unknown as TenantContext,
      { announceStatus: quiet, announceReachedKitchen: quiet } as never,
    );
  }

  /** What a diner's phone calls. Null cancels everything still allowed. */
  async cancel(tableId: string, lines: { orderItemId: string; quantity: number }[] | null): Promise<void> {
    await this.app.$queryRaw`SELECT cancel_table_order(${tableId}::uuid,
      ${lines ? JSON.stringify(lines) : null}::jsonb, 'changed_mind'::text, NULL::text)`;
  }

  async events(orderId: string): Promise<{ id: string; kind: string; data: unknown; roundId: string | null }[]> {
    const r = await this.admin.query(
      `SELECT id::text, kind, data, round_id AS "roundId" FROM order_events WHERE order_id = $1 ORDER BY id`, [orderId]);
    return r.rows;
  }

  async drop(): Promise<void> {
    await this.admin.query("DELETE FROM businesses WHERE id = $1", [this.biz]);
    if (!this.ownsConnections) return;
    await this.admin.query("DELETE FROM users WHERE id = $1", [this.owner]);
    await this.app.$disconnect();
    await this.admin.end();
  }
}
