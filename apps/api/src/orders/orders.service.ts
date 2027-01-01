import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { OrderStatus } from "@prisma/client";
import { BusinessesService } from "../businesses/businesses.service";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../prisma/tenant-context";
import { cleanPgMessage } from "../common/pg-message";
import { NotificationsService } from "../notifications/notifications.service";
import type { CancelledLine, PlacedOrder } from "../notifications/events";
import { KITCHEN_BOARD } from "../notifications/visibility";
import type {
  AccessRole,
  CancelOrderInput,
  EditOrderItemInput,
  ParcelCustomer,
  ParcelOrderInput,
  PaymentMode,
  StaffOrderInput,
} from "@menu/shared";
import { PARCEL_LABEL } from "@menu/shared";
import { generateTableToken } from "../tables/tables.service";
import { shapeBill } from "../billing/billing.service";
import {
  ALLOWED_TRANSITIONS,
  OPEN_STATUSES,
  canRoleSetStatus,
  canTransition,
} from "./transitions";
import { stripPrices } from "./kitchen-shape";

export interface PlaceLine {
  itemId: string;
  variantId?: string | null;
  quantity: number;
  /** Staff only: the diner's route does not take one. */
  note?: string | null;
}

/** What `cancel_table_order` hands back, in the one round trip. */
export interface CancellationResult {
  orderId: string;
  /** True when nothing was left, so the order itself is cancelled too. */
  orderCancelled: boolean;
  dailyNumber: number;
  tableLabel: string;
  currency: string;
  reason: CancelOrderInput["reason"];
  remark: string | null;
  lines: CancelledLine[];
  /** The order as it now stands, or null once it is cancelled outright. */
  order: PlacedOrder | null;
}

/**
 * Whether moving a round prints something: a KOT as it first leaves
 * `placed`, or a void slip when the kitchen already had one. The same rule
 * order_rounds_log_status_fn applies when it writes the ticket.
 */
function givesKitchenPaper(from: OrderStatus, to: OrderStatus): boolean {
  if (from === "placed") return KITCHEN_BOARD.includes(to);
  return to === "cancelled" && OPEN_STATUSES.includes(from);
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessesService,
    private readonly tenant: TenantContext,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Diner side ────────────────────────────────────────────────────────────

  /**
   * Appends a round to the table's open order, creating the order if there
   * isn't one.
   *
   * The work happens inside `place_table_round`, a SECURITY DEFINER function,
   * for two reasons that are not about convenience. A diner has no
   * app.current_user_id, so the menu and order tables are correctly invisible
   * to them under RLS — the alternative would be widening those policies for
   * everyone. And doing it in one statement means prices are read from the
   * menu in the same transaction that writes them, and an advisory lock
   * serialises two phones tapping "Place order" at once into one order with
   * two batches rather than a lost race.
   *
   * The client sends item ids and quantities. It never sends a price.
   */
  async placeRound(
    businessId: string,
    tableId: string,
    lines: PlaceLine[],
  ): Promise<PlacedOrder | null> {
    const order = await this.tenant.withoutTenant((db) =>
      this.insertRound(db, businessId, tableId, lines),
    );

    // Awaited, not fired and forgotten. On a serverless runtime the instance
    // can be frozen the moment the response is written, so work left running
    // past that point is not slow — it simply never happens. The method
    // swallows its own failures, so this cannot cost the diner their order.
    if (order) await this.notifications.announceRound(businessId, tableId, order);

    return order;
  }

  private async insertRound(
    db: Pick<PrismaService["db"], "$queryRaw">,
    businessId: string,
    tableId: string,
    lines: PlaceLine[],
  ): Promise<PlacedOrder | null> {
    if (lines.length === 0) throw new BadRequestException("Add something first");

    const payload = JSON.stringify(
      lines.map((l) => ({
        itemId: l.itemId,
        variantId: l.variantId ?? null,
        quantity: l.quantity,
        note: l.note ?? null,
      })),
    );
    try {
      const rows = await db.$queryRaw<
        { place_table_round: PlacedOrder | null }[]
      >`SELECT place_table_round(${tableId}::uuid, ${businessId}::uuid, ${payload}::jsonb) AS place_table_round`;
      return rows[0]?.place_table_round ?? null;
    } catch (err) {
      // The function raises check_violation for anything the person ordering
      // can fix themselves — a sold-out dish, a missing size. Those are 400s
      // with the message as written, not 500s.
      const message = err instanceof Error ? err.message : "";
      const match = /ERROR: (.+)/.exec(message);
      if (match) throw new BadRequestException(cleanPgMessage(match[1]!));
      throw err;
    }
  }

  /**
   * Cancels a diner's whole order, or some units of some of its lines.
   *
   * Every rule the owner set — the switch, the window, which statuses still
   * allow it, whether single dishes may go at all — is checked inside
   * `cancel_table_order`, against that transaction's own clock and the
   * settings as they are at that instant. Nothing sent from the phone is
   * load-bearing: the deadlines it was given are there so it can hide a
   * button that would fail, not so it can decide the answer.
   *
   * The same advisory lock `place_table_round` takes serialises this against
   * a round arriving on the same table.
   */
  async cancelForTable(
    businessId: string,
    tableId: string,
    input: CancelOrderInput,
  ): Promise<CancellationResult> {
    const lines = input.lines
      ? JSON.stringify(
          input.lines.map((l) => ({
            orderItemId: l.orderItemId,
            quantity: l.quantity,
          })),
        )
      : null;

    const result = await this.tenant.withoutTenant(async (db) => {
      try {
        const rows = await db.$queryRaw<
          { cancel_table_order: CancellationResult }[]
        >`SELECT cancel_table_order(${tableId}::uuid, ${lines}::jsonb, ${input.reason}::text, ${
          input.remark ?? null
        }::text) AS cancel_table_order`;
        return rows[0]?.cancel_table_order ?? null;
      } catch (err) {
        // The function raises check_violation for everything a diner could
        // have done differently — too late, already being made, cancelling
        // more than they ordered. Those are 400s carrying the message as
        // written, because the message is the whole answer.
        const message = err instanceof Error ? err.message : "";
        const match = /ERROR: (.+)/.exec(message);
        if (match) throw new BadRequestException(cleanPgMessage(match[1]!));
        throw err;
      }
    });

    if (!result) throw new NotFoundException("You have no open order");

    // Awaited rather than fired and forgotten: on a serverless runtime the
    // instance can be frozen the moment the response is written. This is the
    // one notification the kitchen may be mid-dish for, so losing it is worse
    // than the milliseconds it costs.
    await this.notifications.announceCancellation(
      businessId,
      tableId,
      result.orderId,
      {
        tableLabel: result.tableLabel,
        dailyNumber: result.dailyNumber,
        currency: result.currency,
        orderCancelled: result.orderCancelled,
        lines: result.lines,
        reason: result.reason,
        remark: result.remark,
      },
    );

    return result;
  }

  /** The table's open order, or null. Completed orders are gone from here. */
  async currentForTable(tableId: string): Promise<unknown | null> {
    return this.tenant.withoutTenant(async (db) => {
      const rows = await db.$queryRaw<
        { get_table_order: unknown | null }[]
      >`SELECT get_table_order(${tableId}::uuid) AS get_table_order`;
      return rows[0]?.get_table_order ?? null;
    });
  }

  /**
   * The diner's view of their own table.
   *
   * Goes through a SECURITY DEFINER function because `tables` is under the
   * owner RLS policy and a diner has no user id on the connection — an
   * ordinary query would correctly return nothing for them.
   */
  async tableContext(tableId: string, businessId: string): Promise<TableContext | null> {
    return this.tenant.withoutTenant(async (db) => {
      const rows = await db.$queryRaw<
        { get_table_context: TableContext | null }[]
      >`SELECT get_table_context(${tableId}::uuid, ${businessId}::uuid) AS get_table_context`;
      return rows[0]?.get_table_context ?? null;
    });
  }

  async resolveToken(token: string) {
    return this.tenant.withoutTenant(async (db) => {
      const rows = await db.$queryRaw<
        { resolve_table_token: ResolvedTable | null }[]
      >`SELECT resolve_table_token(${token}) AS resolve_table_token`;
      const resolved = rows[0]?.resolve_table_token;
      if (!resolved) throw new NotFoundException("That table code is not valid");
      return resolved;
    });
  }

  // ── Staff side ────────────────────────────────────────────────────────────

  async listForBusiness(
    userId: string,
    businessId: string,
    scope: "open" | "today" | "collect",
  ) {
    const { role } = await this.businesses.assertAccess(userId, businessId, {
      // Collecting payment is till work, not the pass's — the same reason
      // ROLE_TARGETS withholds `paid` from the kitchen.
      allow: scope === "collect" ? ["owner"] : ["owner", "kitchen"],
    });

    // `business_day` is written by Postgres with CURRENT_DATE, so "today" has
    // to be asked of Postgres too. Building a local midnight in JS and
    // comparing it to a DATE column resolves to the previous day in any
    // timezone ahead of UTC — in IST that meant today's orders never matched
    // and the history was always empty.
    const [{ today }] = await this.prisma.db.$queryRaw<{ today: Date }[]>`
      SELECT CURRENT_DATE AS today
    `;

    const orders = await this.prisma.db.order.findMany({
      where: {
        businessId,
        ...(scope === "open"
          ? { status: { in: OPEN_STATUSES } }
          : scope === "collect"
            ? // Served, not yet paid. A day back is enough for the board;
              // anything older is chased from the Sales page.
              { status: "completed", completedAt: { gte: new Date(Date.now() - 86_400_000) } }
            : { businessDay: today }),
      },
      // Running orders first. The board groups by status in the browser, so
      // the effect is that a table that has come back sits at the top of
      // whichever column it is in rather than behind tables seated after it.
      orderBy: [{ isRunning: "desc" }, { status: "asc" }, { placedAt: "asc" }],
      include: {
        table: { select: { id: true, label: true, kind: true } },
        // The board prints and advances one round at a time, so it needs the
        // rounds themselves — each with its own status and KOT number, which
        // a flattened item list cannot carry.
        rounds: {
          orderBy: { seq: "asc" },
          include: { items: { orderBy: { createdAt: "asc" } } },
        },
        // The flat list stays: every existing reader of this payload still
        // uses it. Ordering by createdAt alone is round order — a round's
        // items are written in one statement, after every item of the round
        // before it — so the join back to order_rounds buys nothing here.
        items: { orderBy: { createdAt: "asc" } },
        // A cancelled line is deleted from `items` outright, so without this
        // the board would show an order quietly shrinking with no account of
        // why — and staff would go on cooking what is no longer there.
        cancellations: { orderBy: { createdAt: "asc" } },
        bill: { select: { id: true, total: true, paymentMode: true } },
      },
    });

    return stripPrices(orders, role);
  }

  /**
   * One order's timeline.
   *
   * A route of its own rather than a field on the board's response. The board
   * polls both scopes every five seconds; embedding six-ish rows per order in
   * both, forever, to fill a panel that is collapsed by default is a poor
   * trade. This is called when a card is expanded and after it advances.
   */
  async listEvents(userId: string, businessId: string, orderId: string) {
    const { role } = await this.businesses.assertAccess(userId, businessId, {
      allow: ["owner", "kitchen"],
    });

    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { id: true },
    });
    if (!order) throw new NotFoundException("Order not found");

    const events = await this.prisma.db.orderEvent.findMany({
      where: { orderId },
      // By id, not by `at`: two events in the same millisecond must still
      // render in the order they happened.
      orderBy: { id: "asc" },
    });

    // BigInt does not survive JSON.stringify, and the id is only ever a React
    // key on the way out.
    const mapped = events.map((e) => ({
      id: Number(e.id),
      kind: e.kind,
      at: e.at.toISOString(),
      data: e.data,
      actorId: e.actorId,
    }));

    return stripPrices(mapped, role);
  }

  /**
   * Staff's override on the running-order flag.
   *
   * Per order, not per table. Clearing table 5's flag says "this one is
   * wrong", not "never flag table 5 again" — a table-level mute would be a
   * second piece of state with its own lifetime and no obvious end, and the
   * next party seated there would inherit it.
   *
   * Open orders only. A served order's flag is a record of what was true
   * when it arrived, and the same reasoning that stops `setStatus` reopening
   * a completed order stops this rewriting one.
   *
   * No notification: this is staff correcting their own board, and the diner
   * was never told about the flag in the first place.
   */
  async setRunning(
    userId: string,
    businessId: string,
    orderId: string,
    running: boolean,
  ) {
    await this.businesses.assertOwns(userId, businessId);

    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { id: true, status: true },
    });
    if (!order) throw new NotFoundException("Order not found");

    if (!OPEN_STATUSES.includes(order.status)) {
      throw new ConflictException(
        `An order that is ${order.status} can no longer be changed`,
      );
    }

    await this.prisma.db.order.update({
      where: { id: orderId },
      data: { isRunning: running },
    });

    // `assertOwns` above admits owners and nobody else, so the role is not in
    // doubt here. Named rather than inferred so the strip is visible at every
    // call site: the day this route is opened to the kitchen, this line is
    // what has to change, in the same edit.
    return this.orderForBoard(businessId, orderId, "owner");
  }

  /**
   * One order in the shape the staff board draws.
   *
   * A read rather than an `include` on the write it follows, because the
   * write is no longer the whole story: moving a round leaves the order's own
   * status to an AFTER trigger, and anything returned by the UPDATE that
   * caused it would carry the status from before the trigger ran.
   *
   * Stripped here, for the same reason stripPrices exists at all: this
   * include is the same shape `listForBusiness` strips, and it is handed
   * straight back by three mutating methods a kitchen account may call. A
   * response that has left the server has leaked whatever is in it, whatever
   * the browser then chooses to render — so the strip belongs at the one
   * place all three share, not at each of them.
   */
  private async orderForBoard(
    businessId: string,
    orderId: string,
    role: AccessRole,
  ) {
    const order = await this.prisma.db.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      include: {
        table: { select: { id: true, label: true, kind: true } },
        rounds: {
          orderBy: { seq: "asc" },
          include: { items: { orderBy: { createdAt: "asc" } } },
        },
        items: { orderBy: { createdAt: "asc" } },
        cancellations: { orderBy: { createdAt: "asc" } },
        bill: { select: { id: true, total: true, paymentMode: true } },
      },
    });

    return stripPrices(order, role);
  }

  /**
   * Waits out a diner's cancellation or new round on this order's table.
   *
   * The same lock `cancel_table_order` and `place_table_round` take, and
   * taken first here as it is there. Without it a diner cancelling a round's
   * last dish holds the order and wants the round, while staff accepting that
   * round hold the round and want the order: a deadlock, and an error for one
   * of them. Held until the request's transaction ends, so every status read
   * must come after it.
   */
  private async lockTable(businessId: string, orderId: string): Promise<void> {
    await this.prisma.db.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(table_id::text))
      FROM orders WHERE id = ${orderId}::uuid AND business_id = ${businessId}::uuid`;
  }

  /**
   * Tells the table's screens, and the kitchen's when it has new paper.
   *
   * After the commit, or a screen or printer that asks at once is answered
   * with the state from before the change it was told about.
   *
   * The kitchen's half stays conditional because it rings a bell. A round
   * leaving `placed` is also what releases the diner's "New order" row, held
   * back from the kitchen until then (see notifications/visibility.ts).
   */
  private async announceMove(businessId: string, tableId: string, kitchen: boolean): Promise<void> {
    await this.tenant.afterCommit(() => this.notifications.announceStatus(tableId));
    if (kitchen) {
      await this.tenant.afterCommit(() => this.notifications.announceReachedKitchen(businessId));
    }
  }

  /**
   * A round the owner takes by mouth, accepted as it is placed.
   *
   * Nobody is left to accept it: the person who would is the one who typed
   * it in. So it goes straight to the kitchen, KOT and all, and no "New
   * order" notification is sent to tell them of their own order. One
   * transaction, so there is never a round placed and not accepted.
   */
  async placeByStaff(userId: string, businessId: string, tableId: string, input: StaffOrderInput) {
    await this.businesses.assertOwns(userId, businessId);
    const table = await this.prisma.db.table.findFirst({
      where: { id: tableId, businessId, kind: "table" },
      select: { id: true },
    });
    if (!table) throw new NotFoundException("Table not found");
    return this.placeAccepted(userId, businessId, tableId, input);
  }

  /**
   * A new parcel, in a slot no other open parcel is using.
   *
   * The lock is what stops two tills being given the same slot, where the
   * second customer's dishes would join the first one's order.
   */
  async placeParcel(userId: string, businessId: string, input: ParcelOrderInput) {
    await this.businesses.assertOwns(userId, businessId);
    await this.prisma.db.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`parcel:${businessId}`}))`;
    const slot =
      (await this.prisma.db.table.findFirst({
        where: { businessId, kind: "parcel", orders: { none: { status: { in: OPEN_STATUSES } } } },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      })) ??
      (await this.prisma.db.table.create({
        data: {
          businessId,
          kind: "parcel",
          label: PARCEL_LABEL,
          // Every row has one. This one is never shown or printed.
          token: generateTableToken(),
          position: 0,
        },
        select: { id: true },
      }));
    return this.placeAccepted(userId, businessId, slot.id, input, {
      // The slot's last customer coming back is not this one.
      isRunning: false,
      customerName: input.customerName || null,
      customerPhone: input.customerPhone || null,
    });
  }

  /** More for a parcel. By its order, because its slot may be another's by now. */
  async addToParcel(userId: string, businessId: string, orderId: string, input: StaffOrderInput) {
    const parcel = await this.openParcel(userId, businessId, orderId);
    this.assertNotPrepaid(parcel.bill);
    return this.placeAccepted(userId, businessId, parcel.tableId, input);
  }

  /** An open parcel, read under its lock. */
  private async openParcel(userId: string, businessId: string, orderId: string) {
    await this.businesses.assertOwns(userId, businessId);
    await this.lockTable(businessId, orderId);
    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId, table: { kind: "parcel" } },
      include: { bill: { select: { paidAt: true } }, rounds: true },
    });
    if (!order) throw new NotFoundException("Parcel not found");
    if (!OPEN_STATUSES.includes(order.status)) {
      throw new ConflictException(
        order.status === "cancelled"
          ? "This parcel was cancelled and cannot be changed"
          : "This parcel has been handed over and cannot be changed",
      );
    }
    return order;
  }

  /** The bill a customer has paid is the one they keep. */
  private assertNotPrepaid(bill: { paidAt: Date | null } | null): void {
    if (bill?.paidAt) {
      throw new ConflictException("This parcel is already paid. Undo the payment to change it");
    }
  }

  async setCustomer(userId: string, businessId: string, orderId: string, input: ParcelCustomer) {
    const parcel = await this.openParcel(userId, businessId, orderId);
    const customerName = input.customerName === undefined ? undefined : input.customerName || null;
    const customerPhone = input.customerPhone === undefined ? undefined : input.customerPhone || null;
    await this.prisma.db.order.update({ where: { id: orderId }, data: { customerName, customerPhone } });
    if (customerName !== undefined && customerName !== parcel.customerName) {
      for (const round of parcel.rounds) await this.outdateKot(round);
    }
    return this.orderForBoard(businessId, orderId, "owner");
  }

  /**
   * Takes the money for a parcel still being made.
   *
   * Only the bill knows. The order stays open, or the kitchen would lose it;
   * handing it over is what settles it (see settlePrepaid).
   */
  async prepay(userId: string, businessId: string, orderId: string, mode: PaymentMode) {
    const parcel = await this.openParcel(userId, businessId, orderId);
    this.assertNotPrepaid(parcel.bill);
    await this.prisma.db.$queryRaw`SELECT generate_bill(${orderId}::uuid, ${businessId}::uuid)`;
    await this.prisma.db.bill.update({
      where: { orderId },
      data: { paymentMode: mode, paidAt: new Date() },
    });
    await this.logPayment(userId, businessId, orderId, "payment.taken", mode);
    return this.orderForBoard(businessId, orderId, "owner");
  }

  /** Money given back, or taken by mistake. The parcel can be changed again. */
  async undoPrepay(userId: string, businessId: string, orderId: string) {
    const parcel = await this.openParcel(userId, businessId, orderId);
    if (!parcel.bill?.paidAt) throw new ConflictException("This parcel has not been paid");
    await this.prisma.db.bill.update({
      where: { orderId },
      data: { paymentMode: null, paidAt: null },
    });
    await this.logPayment(userId, businessId, orderId, "payment.undone");
    return this.orderForBoard(businessId, orderId, "owner");
  }

  private async logPayment(
    actorId: string, businessId: string, orderId: string, kind: string, mode?: PaymentMode,
  ): Promise<void> {
    await this.prisma.db.orderEvent.create({
      data: { orderId, businessId, kind, actorId, data: mode ? { mode } : {} },
    });
  }

  /** Handed over and already paid for: there is nothing left to collect. */
  private async settlePrepaid(businessId: string, orderId: string): Promise<void> {
    await this.prisma.db.order.updateMany({
      where: { id: orderId, businessId, status: "completed", bill: { paidAt: { not: null } } },
      data: { status: "paid", completedAt: new Date() },
    });
  }

  /** Places a round and sends it to the kitchen, in the caller's transaction. */
  private async placeAccepted(
    userId: string,
    businessId: string,
    tableId: string,
    input: StaffOrderInput,
    about: { isRunning?: boolean; customerName?: string | null; customerPhone?: string | null } = {},
  ) {
    const order = await this.insertRound(this.prisma.db, businessId, tableId, input.items);
    if (!order) throw new ConflictException("That order did not go through. Try again.");

    // The newest is ours: placing it took the table's lock, held until commit.
    const round = await this.prisma.db.orderRound.findFirstOrThrow({
      where: { orderId: order.id, businessId },
      orderBy: { seq: "desc" },
      select: { id: true },
    });
    // Before it is accepted, because that is what writes the KOT.
    if (input.note || Object.keys(about).length > 0) {
      await this.prisma.db.order.update({
        where: { id: order.id },
        data: { ...about, note: input.note || undefined },
      });
    }
    if (input.printKot) {
      return this.setRoundStatus(userId, businessId, order.id, round.id, "accepted");
    }
    await this.prisma.db.orderRound.update({ where: { id: round.id }, data: { kotState: "skipped" } });
    return this.withoutPaper(() =>
      this.setRoundStatus(userId, businessId, order.id, round.id, "accepted"),
    );
  }

  /** Runs a move with the ticket it would have printed left out of its event. */
  private async withoutPaper<T>(move: () => Promise<T>): Promise<T> {
    await this.prisma.db.$executeRaw`SELECT set_config('app.skip_kitchen_paper', 'on', true)`;
    const moved = await move();
    await this.prisma.db.$executeRaw`SELECT set_config('app.skip_kitchen_paper', '', true)`;
    return moved;
  }

  // ── Staff changing an order already placed ───────────────────────────────

  /** One line of an order that can still be changed, read under the table's lock. */
  private async lineToChange(userId: string, businessId: string, orderId: string, itemId: string) {
    await this.businesses.assertOwns(userId, businessId);
    await this.lockTable(businessId, orderId);
    const line = await this.prisma.db.orderItem.findFirst({
      where: { id: itemId, orderId, businessId },
      include: {
        round: true,
        order: { select: { status: true, tableId: true, bill: { select: { paidAt: true } } } },
      },
    });
    if (!line) throw new NotFoundException("That dish is no longer on the order");
    this.assertUnsettled(line.order.status);
    if (line.round.status === "cancelled") {
      throw new ConflictException("That round was cancelled and cannot be changed");
    }
    return line;
  }

  /** Served and unpaid can still be put right. Paid cannot: the money is in. */
  private assertUnsettled(status: OrderStatus): void {
    if (status === "paid" || status === "cancelled") {
      throw new ConflictException(`This order is ${status} and cannot be changed`);
    }
  }

  /**
   * Changes a line's quantity, price or note.
   *
   * The one place a price comes from a person and not from the menu: the
   * owner's own, on their own order, and logged with who and from what.
   */
  async editItem(
    userId: string,
    businessId: string,
    orderId: string,
    itemId: string,
    change: EditOrderItemInput,
  ) {
    const line = await this.lineToChange(userId, businessId, orderId, itemId);
    const note = change.note === undefined ? undefined : change.note || null;
    const quantity =
      change.quantity !== undefined && change.quantity !== line.quantity ? change.quantity : undefined;
    const unitPrice =
      change.unitPrice !== undefined && change.unitPrice !== Number(line.unitPrice)
        ? change.unitPrice
        : undefined;
    const noted = note !== undefined && note !== line.note;
    if (quantity === undefined && unitPrice === undefined && !noted) {
      return this.orderForBoard(businessId, orderId, "owner");
    }

    if (quantity !== undefined || unitPrice !== undefined) this.assertNotPrepaid(line.order.bill);

    await this.prisma.db.orderItem.update({
      where: { id: itemId },
      data: { quantity, unitPrice, note },
    });
    if (quantity !== undefined || unitPrice !== undefined) {
      // The database's clock, which is the one the bill's own time is from.
      await this.prisma.db.$executeRaw`
        UPDATE order_items SET changed_at = clock_timestamp() WHERE id = ${itemId}::uuid`;
    }
    if (quantity !== undefined || noted) await this.outdateKot(line.round);
    await this.rebill(businessId, orderId, line.order.status);

    await this.prisma.db.orderEvent.create({
      data: {
        orderId,
        businessId,
        roundId: line.roundId,
        kind: "item.changed",
        actorId: userId,
        data: {
          name: line.nameSnapshot,
          variant: line.variantSnapshot,
          ...(quantity !== undefined && { quantity: { from: line.quantity, to: quantity } }),
          // Under a key stripPrices knows: the kitchen reads this log too.
          ...(unitPrice !== undefined && {
            price: { from: line.unitPrice.toFixed(2), to: unitPrice.toFixed(2) },
          }),
          ...(noted && { note }),
        },
      },
    });
    await this.announceMove(businessId, line.order.tableId, false);
    return this.orderForBoard(businessId, orderId, "owner");
  }

  /** A served order's total is read off its bill, so the bill keeps up at once. */
  private async rebill(businessId: string, orderId: string, status: OrderStatus): Promise<void> {
    if (status !== "completed") return;
    await this.prisma.db.$queryRaw`SELECT generate_bill(${orderId}::uuid, ${businessId}::uuid)`;
  }

  /** The kitchen is holding a KOT that no longer says what is wanted. */
  private async outdateKot(round: { id: string; status: OrderStatus; kotState: string }) {
    if (round.kotState !== "sent" || !KITCHEN_BOARD.includes(round.status)) return;
    await this.prisma.db.orderRound.update({ where: { id: round.id }, data: { kotState: "changed" } });
  }

  /** Takes one line off an order, and tells the kitchen on paper if asked to. */
  async removeItem(
    userId: string,
    businessId: string,
    orderId: string,
    itemId: string,
    printKot: boolean,
  ) {
    const line = await this.lineToChange(userId, businessId, orderId, itemId);
    this.assertNotPrepaid(line.order.bill);
    const live = OPEN_STATUSES.includes(line.round.status);
    const left = await this.prisma.db.orderItem.findMany({
      where: { orderId, id: { not: itemId }, round: { status: { not: "cancelled" } } },
      select: { roundId: true },
    });
    if (left.length === 0 && line.order.status === "completed") {
      throw new ConflictException("This is the only dish on a served order, so it cannot be removed");
    }

    const { id: entry } = await this.prisma.db.orderItemCancellation.create({
      data: {
        businessId,
        orderId,
        quantity: line.quantity,
        nameSnapshot: line.nameSnapshot,
        variantSnapshot: line.variantSnapshot,
        unitPrice: line.unitPrice,
        reason: "other",
        remark: "Removed by staff",
        cancelledBy: "staff",
      },
    });
    // The bill reads this, for a line that is no longer there to say so itself.
    await this.prisma.db.$executeRaw`
      UPDATE order_item_cancellations SET created_at = clock_timestamp()
       WHERE id = ${entry}::uuid`;

    const paper = printKot && KITCHEN_BOARD.includes(line.round.status);
    if (paper) {
      const gone = JSON.stringify([
        {
          quantity: line.quantity,
          name: line.nameSnapshot,
          variant: line.variantSnapshot,
          note: line.note,
        },
      ]);
      await this.prisma.db.$queryRaw`
        SELECT fire_round_ticket(${businessId}::uuid, ${line.roundId}::uuid, ${gone}::jsonb)`;
    }
    await this.prisma.db.orderItem.delete({ where: { id: itemId } });
    await this.rebill(businessId, orderId, line.order.status);

    // A round with nothing left in it is cancelled, as when a diner empties one.
    if (live && !left.some((i) => i.roundId === line.roundId)) {
      await this.prisma.db.orderRound.update({
        where: { id: line.roundId },
        data: { status: "cancelled", completedAt: new Date() },
      });
    }
    await this.announceMove(businessId, line.order.tableId, paper);
    return this.orderForBoard(businessId, orderId, "owner");
  }

  async setNote(userId: string, businessId: string, orderId: string, note: string | null) {
    await this.businesses.assertOwns(userId, businessId);
    await this.lockTable(businessId, orderId);
    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { status: true, note: true, rounds: true },
    });
    if (!order) throw new NotFoundException("Order not found");
    this.assertUnsettled(order.status);
    if ((note || null) !== order.note) {
      await this.prisma.db.order.update({ where: { id: orderId }, data: { note: note || null } });
      for (const round of order.rounds) await this.outdateKot(round);
    }
    return this.orderForBoard(businessId, orderId, "owner");
  }

  async printKot(userId: string, businessId: string, orderId: string, roundId: string) {
    await this.businesses.assertOwns(userId, businessId);
    await this.lockTable(businessId, orderId);
    const round = await this.prisma.db.orderRound.findFirst({
      where: { id: roundId, orderId, businessId },
      select: { status: true },
    });
    if (!round) throw new NotFoundException("Round not found");
    if (!KITCHEN_BOARD.includes(round.status)) {
      throw new ConflictException("The kitchen is not working on that round");
    }
    await this.prisma.db.$queryRaw`
      SELECT fire_round_ticket(${businessId}::uuid, ${roundId}::uuid)`;
    await this.prisma.db.orderRound.update({ where: { id: roundId }, data: { kotState: "sent" } });
    await this.tenant.afterCommit(() => this.notifications.announceReachedKitchen(businessId));
    return this.orderForBoard(businessId, orderId, "owner");
  }

  /**
   * Served and paid at once, which is what closing a table means at a till.
   *
   * Both or neither: they share the request's transaction, so a table is
   * never left served with nobody told that the money was not recorded.
   */
  async closeAndPay(userId: string, businessId: string, orderId: string, mode: PaymentMode) {
    await this.businesses.assertOwns(userId, businessId);
    await this.lockTable(businessId, orderId);
    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { status: true },
    });
    if (!order) throw new NotFoundException("Order not found");
    if (OPEN_STATUSES.includes(order.status)) {
      await this.setStatus(userId, businessId, orderId, "completed");
    }
    return this.markPaid(userId, businessId, orderId, mode);
  }

  /**
   * Moves the whole table along — and, at `completed`, closes it.
   *
   * Still the board's one-tap action on an order card, so it keeps its route
   * and its signature. What changed underneath is who writes `orders.status`:
   * nobody here. The column is derived from the rounds by trigger, so this
   * method moves the rounds and lets the derivation follow. Writing it here
   * as well was two authors for one fact — and the hand-written value was not
   * even the one that lasted, since the next round to move silently replaced
   * it with what the rounds actually said.
   *
   * That makes closing a table literally that: finish everything still live
   * on it. A single round left behind holds the order open through the
   * derivation, and the table the owner just settled reappears on the board.
   */
  async setStatus(
    userId: string,
    businessId: string,
    orderId: string,
    next: OrderStatus,
    printKot = true,
  ) {
    const { role } = await this.businesses.assertAccess(userId, businessId, {
      allow: ["owner", "kitchen"],
    });
    await this.lockTable(businessId, orderId);

    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        id: true,
        status: true,
        rounds: { select: { status: true } },
        bill: { select: { paidAt: true } },
      },
    });
    if (!order) throw new NotFoundException("Order not found");

    // Paid needs a payment mode, so it has its own route.
    if (next === "paid") {
      throw new BadRequestException("Use the Paid action to record how it was paid");
    }

    // A finished order stays finished. Reopening one would put two open orders
    // on a table that has since seated new diners.
    //
    // Two different refusals on purpose. The state machine refusing is a
    // fact about the order and reads as 409; a role refusing is a fact about
    // the person and reads as 403. Collapsing them would tell a kitchen user
    // their order was in the wrong state when it was not.
    if (!ALLOWED_TRANSITIONS[order.status].includes(next)) {
      throw new ConflictException(
        `An order that is ${order.status} cannot be moved to ${next}`,
      );
    }
    if (!canRoleSetStatus(role, order.status, next)) {
      throw new ForbiddenException(`You cannot move an order to ${next}`);
    }

    if (next === "cancelled") this.assertNotPrepaid(order.bill);

    // Which live rounds this move actually applies to.
    //
    // A round already at or past `next` is left where it is, not refused. The
    // order's status is its LEAST advanced live round, so a table reading
    // "Being made" can already hold a round that is ready; tapping Ready on
    // it is a legal move on the order and a no-op on that round. Refusing the
    // whole call because one round had nowhere left to go would make exactly
    // the multi-round table this feature exists for unservable. Closing a
    // table is the case where nothing is excluded: every live status can
    // reach `completed`.
    //
    // Terminal rounds are out of it entirely, which is the other half of the
    // same rule — a chai cancelled an hour ago is not completed when the
    // table is.
    const movable = OPEN_STATUSES.filter((from) => canTransition(from, next));

    // One statement, not a read followed by an update each. It is the same
    // set either way — the filter above is the state machine, which is the
    // same thing the per-round check would have asked — and the round trips
    // a staff board makes over a hotel's wifi are the budget that matters
    // here (see TENANT_TX_TIMEOUT_MS). Atomic without asking for it either:
    // the whole request already runs inside the transaction TenantInterceptor
    // opened, and prisma.db is that transaction's client — which is why it
    // has no $transaction of its own to wrap this in.
    //
    // No role check beyond the one already made on the order.
    // `canRoleSetStatus` is `canTransition` and ROLE_TARGETS together; the
    // filter above has settled the first for every round this touches, and
    // the second asks only about `next` and the person, neither of which
    // varies from one round to the next.
    const move = () => this.prisma.db.orderRound.updateMany({
      where: { orderId, businessId, status: { in: movable } },
      data: {
        status: next,
        // `undefined`, not null, for the same reason as setRoundStatus: a
        // timestamp this move did not produce is left out of the UPDATE
        // rather than overwritten. It is also what keeps a kitchen move
        // legal — order_rounds_kitchen_guard compares completed_at and raises
        // 42501 on a staff write that changes it, and `new Date()` always
        // would.
        acceptedAt: next === "accepted" ? new Date() : undefined,
        completedAt:
          next === "completed" || next === "cancelled" ? new Date() : undefined,
      },
    });

    const { count } = await (printKot ? move() : this.withoutPaper(move));

    // Nothing moved, so no trigger fired, so the order's status is wherever it
    // already was — and the caller would otherwise be told 200, which is
    // indistinguishable from having worked. On healthy data this cannot
    // happen: the order's status IS its least advanced live round, that round
    // sits at a status the guard above has just proved can reach `next`, and
    // so it is in `movable`. It can happen on a row the hand-write this method
    // used to do left divergent — a live `orders.status` over rounds that are
    // all terminal, which the derivation would never produce. Such an order
    // can never be closed, and `orders_one_open_per_table` then blocks the
    // table taking any new order at all. Loud, with the id in it, beats a
    // table that silently stops working and no line anywhere saying why.
    if (count === 0) {
      throw new ConflictException(
        `Order ${orderId} has no live round to move to ${next}; its status disagrees with its rounds`,
      );
    }

    if (next === "completed" && order.bill?.paidAt) await this.settlePrepaid(businessId, orderId);
    const updated = await this.orderForBoard(businessId, orderId, role);

    // The diner's screen is listening on its table's topic. Nothing is
    // stored for them: they need the order's current state, which
    // get_table_order already returns, not a log of how it got there.
    await this.announceMove(
      businessId,
      updated.tableId,
      order.rounds.some((r) => givesKitchenPaper(r.status, next)),
    );

    return updated;
  }

  /**
   * Moves one round along.
   *
   * The order's own status is not written here — the derivation trigger does
   * it, atomically, from every round. Writing both would be two authors for
   * one fact, and they would disagree the first time two rounds moved at
   * once.
   */
  async setRoundStatus(
    userId: string,
    businessId: string,
    orderId: string,
    roundId: string,
    next: OrderStatus,
    printKot = true,
  ) {
    const { role } = await this.businesses.assertAccess(userId, businessId, {
      allow: ["owner", "kitchen"],
    });

    await this.lockTable(businessId, orderId);

    // The order's status comes back on the same read: it is what the kitchen
    // bell below is keyed on, and asking for it after the write would be
    // asking for the derived value, which is the thing being compared against.
    const round = await this.prisma.db.orderRound.findFirst({
      where: { id: roundId, orderId, businessId },
      select: {
        id: true,
        status: true,
        seq: true,
        order: { select: { status: true, bill: { select: { paidAt: true } } } },
      },
    });
    if (!round) throw new NotFoundException("Round not found");

    // A settled order is closed to round writes, and this is the only place
    // that can say so. `paid` is a fact about the bill, not about the rounds,
    // so derive_order_status never answers it — any write here fires the
    // derivation trigger, which would quietly put the order back to
    // 'completed' and leave a paid bill on an unpaid order.
    if (round.order.status === "paid") {
      throw new ConflictException("This order has been paid and cannot be changed");
    }

    // The same two refusals, for the same two reasons, as setStatus: the
    // state machine refusing is a fact about the round and reads as 409; a
    // role refusing is a fact about the person and reads as 403.
    if (!ALLOWED_TRANSITIONS[round.status].includes(next)) {
      throw new ConflictException(
        `Round ${round.seq} is ${round.status} and cannot be moved to ${next}`,
      );
    }
    if (!canRoleSetStatus(role, round.status, next)) {
      throw new ForbiddenException(`You cannot move a round to ${next}`);
    }

    if (next === "cancelled") this.assertNotPrepaid(round.order.bill);

    const move = () => this.prisma.db.orderRound.update({
      where: { id: roundId },
      data: {
        status: next,
        // `undefined`, not null: a timestamp this move did not produce is
        // left out of the UPDATE entirely rather than overwritten with null.
        // A round that is accepted, then started, keeps the minute it was
        // accepted — which is the only thing accepted_at is for.
        acceptedAt: next === "accepted" ? new Date() : undefined,
        completedAt:
          next === "completed" || next === "cancelled" ? new Date() : undefined,
      },
    });
    await (printKot ? move() : this.withoutPaper(move));

    if (next === "completed" && round.order.bill?.paidAt) await this.settlePrepaid(businessId, orderId);
    const updated = await this.orderForBoard(businessId, orderId, role);

    // The table is told unconditionally, not only when the order's derived
    // status moved. The diner's payload carries the rounds themselves now —
    // "the chai is ready, the dosa is not" — so accepting KOT 1 while KOT 2 is
    // still waiting changes their screen without changing the order's status
    // at all.
    await this.announceMove(businessId, updated.tableId, givesKitchenPaper(round.status, next));

    return updated;
  }

  /**
   * Settles an order: bills it if it has not been, records how it was paid,
   * and closes it — one transaction (the request's tenant transaction).
   *
   * The order update is guarded on the status we read. Two staff tapping Paid
   * together both pass the first check; only one matches the guarded update,
   * and the other gets a 409 and its whole transaction — including its bill
   * write — rolls back.
   */
  async markPaid(userId: string, businessId: string, orderId: string, mode: PaymentMode) {
    await this.businesses.assertOwns(userId, businessId);

    const found = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { tableId: true },
    });
    if (!found) throw new NotFoundException("Order not found");

    // The lock place_table_round and cancel_table_order take. Held to the end
    // of the request's transaction, it stops a diner's new round landing in
    // this order mid-payment, and makes a second Paid tap wait for the first
    // instead of racing generate_bill into a duplicate bill.
    await this.prisma.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${found.tableId}::text))`;

    // Read again under the lock: the status that matters is the one now.
    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, businessId },
      select: { id: true, status: true, completedAt: true, tableId: true },
    });
    if (!order) throw new NotFoundException("Order not found");
    if (!canTransition(order.status, "paid")) {
      throw new ConflictException(`An order that is ${order.status} cannot be marked paid`);
    }

    // Idempotent: returns the existing bill for an already-served order.
    await this.prisma.db.$queryRaw`SELECT generate_bill(${orderId}::uuid, ${businessId}::uuid)`;

    const now = new Date();
    await this.prisma.db.bill.updateMany({
      where: { orderId, businessId, paidAt: null },
      data: { paymentMode: mode, paidAt: now },
    });

    const moved = await this.prisma.db.order.updateMany({
      where: { id: orderId, businessId, status: order.status },
      data: { status: "paid", completedAt: order.completedAt ?? now },
    });
    if (moved.count !== 1) {
      throw new ConflictException("Someone else just updated this order — refresh and try again");
    }

    const [updated, bill] = await Promise.all([
      // The same board shape every other mutating method returns, so the
      // screen that paid can re-render the card without a second read.
      this.orderForBoard(businessId, orderId, "owner"),
      this.prisma.db.bill.findFirstOrThrow({
        where: { orderId, businessId },
        include: { lines: { orderBy: { position: "asc" } } },
      }),
    ]);

    // Paying prints no kitchen paper. Announced after commit, like every
    // other move — the diner's screen reads the order back.
    await this.announceMove(businessId, order.tableId, false);
    return { order: updated, bill: shapeBill(bill) };
  }
}

export interface TableContext {
  tableId: string;
  tableLabel: string;
  isActive: boolean;
  businessId: string;
  businessName: string;
  publicCode: string;
  currency: string;
}

export interface ResolvedTable {
  tableId: string;
  tableLabel: string;
  businessId: string;
  businessName: string;
  publicCode: string;
}
