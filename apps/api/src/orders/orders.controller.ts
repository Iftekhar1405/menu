import {
  Body,
  Controller,
  Get,
  GoneException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import {
  cancelOrderSchema,
  editOrderItemSchema,
  markPaidSchema,
  orderNoteSchema,
  parcelCustomerSchema,
  parcelOrderSchema,
  printKotSchema,
  staffOrderSchema,
  type CancelOrderInput,
  type EditOrderItemInput,
  type MarkPaidInput,
  type ParcelCustomer,
  type ParcelOrderInput,
  type StaffOrderInput,
} from "@menu/shared";
import type { RequestUser } from "../auth/jwt.strategy";
import { CurrentUser, Public } from "../common/decorators";
import { ZodBody } from "../common/zod.pipe";
import { PublicService } from "../public/public.service";
import {
  CurrentTable,
  TableSessionGuard,
  TableSessionService,
  type TableSession,
} from "../tables/table-session";
import { tableChannel } from "../notifications/channel-name";
import { loadEnv } from "../config/env";
import { OrdersService } from "./orders.service";
import { ORDER_STATUSES } from "./transitions";

const resolveSchema = z.object({ token: z.string().min(8).max(128) });

const placeSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        variantId: z.string().uuid().nullish(),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1)
    .max(60),
});

const statusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
});

/** Cancelling tells the kitchen on paper unless staff said not to. */
const orderStatusSchema = statusSchema.extend({ printKot: z.boolean().default(true) });

const runningSchema = z.object({ running: z.boolean() });

/**
 * Diner-facing ordering.
 *
 * Every route is @Public to the owner guard and guarded instead by
 * TableSessionGuard — a different principal entirely. Nothing here can reach
 * beyond the single table its session names.
 */
@Controller("public")
export class TableOrderController {
  constructor(
    private readonly orders: OrdersService,
    private readonly sessions: TableSessionService,
    private readonly publicMenu: PublicService,
  ) {}

  /** The only unauthenticated route here: trades a printed token for a session. */
  @Public()
  @Post("tables/resolve")
  async resolve(@Body(new ZodBody(resolveSchema)) body: { token: string }) {
    const table = await this.orders.resolveToken(body.token);
    const sessionToken = await this.sessions.mint({
      tableId: table.tableId,
      businessId: table.businessId,
    });
    return {
      sessionToken,
      table: { id: table.tableId, label: table.tableLabel },
      business: { name: table.businessName, publicCode: table.publicCode },
    };
  }

  @Public()
  @UseGuards(TableSessionGuard)
  @Get("table/session")
  session(@CurrentTable() session: TableSession) {
    return this.lookup(session);
  }

  @Public()
  @UseGuards(TableSessionGuard)
  @Get("table/menu")
  async menu(@CurrentTable() session: TableSession) {
    const { business } = await this.lookup(session);
    return this.publicMenu.menuByCode(business.publicCode);
  }

  @Public()
  @UseGuards(TableSessionGuard)
  @Get("table/order")
  currentOrder(@CurrentTable() session: TableSession) {
    return this.orders.currentForTable(session.tableId);
  }

  @Public()
  @UseGuards(TableSessionGuard)
  @Post("table/order")
  async place(
    @CurrentTable() session: TableSession,
    @Body(new ZodBody(placeSchema)) body: z.infer<typeof placeSchema>,
  ) {
    // The function returns the updated order, so no follow-up read is needed.
    return this.orders.placeRound(session.businessId, session.tableId, body.items);
  }

  /**
   * Cancels the whole order, or units of named lines.
   *
   * A POST rather than a DELETE: this writes a record — who cancelled what,
   * why, and in their own words — which is the part the owner keeps. The
   * order rows going away is a consequence, not the point.
   */
  @Public()
  @UseGuards(TableSessionGuard)
  @Post("table/order/cancel")
  async cancel(
    @CurrentTable() session: TableSession,
    @Body(new ZodBody(cancelOrderSchema)) body: CancelOrderInput,
  ) {
    return this.orders.cancelForTable(session.businessId, session.tableId, body);
  }

  /**
   * Resolves the session's table for display, and re-checks it is still
   * active. A session minted this morning must stop working if staff have
   * since taken that table out of service.
   */
  private async lookup(session: TableSession) {
    const ctx = await this.orders.tableContext(session.tableId, session.businessId);

    if (!ctx) throw new NotFoundException("That table no longer exists");
    if (!ctx.isActive) {
      throw new GoneException("This table is no longer taking orders");
    }

    return {
      table: { id: ctx.tableId, label: ctx.tableLabel },
      business: {
        name: ctx.businessName,
        publicCode: ctx.publicCode,
        currency: ctx.currency,
      },
      // The Realtime topic this diner may listen on. Handed out rather than
      // derived client-side: it is an HMAC of the table id, which is what
      // stops a leaked id from becoming a subscription.
      channel: tableChannel(ctx.tableId, loadEnv().REALTIME_CHANNEL_SECRET),
    };
  }
}

/** Staff-facing order board. */
@Controller("businesses/:bid/orders")
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Query("scope") scope: "open" | "today" | "collect" = "open",
  ) {
    return this.orders.listForBusiness(
      user.id,
      bid,
      scope === "today" || scope === "collect" ? scope : "open",
    );
  }

  @Post(":id/paid")
  markPaid(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id") id: string,
    @Body(new ZodBody(markPaidSchema)) body: MarkPaidInput,
  ) {
    return this.orders.markPaid(user.id, bid, id, body.mode);
  }

  @Patch(":id/status")
  setStatus(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id") id: string,
    @Body(new ZodBody(orderStatusSchema)) body: z.infer<typeof orderStatusSchema>,
  ) {
    return this.orders.setStatus(user.id, bid, id, body.status, body.printKot);
  }

  /** The table is done: served and paid in one go. */
  @Post(":id/close")
  close(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodBody(markPaidSchema)) body: MarkPaidInput,
  ) {
    return this.orders.closeAndPay(user.id, bid, id, body.mode);
  }

  @Patch(":id/note")
  setNote(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodBody(orderNoteSchema)) body: z.infer<typeof orderNoteSchema>,
  ) {
    return this.orders.setNote(user.id, bid, id, body.note);
  }

  @Patch(":id/items/:iid")
  editItem(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("iid", ParseUUIDPipe) iid: string,
    @Body(new ZodBody(editOrderItemSchema)) body: EditOrderItemInput,
  ) {
    return this.orders.editItem(user.id, bid, id, iid, body);
  }

  @Post(":id/items/:iid/remove")
  removeItem(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("iid", ParseUUIDPipe) iid: string,
    @Body(new ZodBody(printKotSchema)) body: z.infer<typeof printKotSchema>,
  ) {
    return this.orders.removeItem(user.id, bid, id, iid, body.printKot);
  }

  /** A KOT of the round as it stands: one that was skipped, or has changed since. */
  @Post(":id/rounds/:rid/kot")
  printKot(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("rid", ParseUUIDPipe) rid: string,
  ) {
    return this.orders.printKot(user.id, bid, id, rid);
  }

  /**
   * Moves one round of an order along, leaving its siblings where they are.
   *
   * The round-level counterpart of the route above. The order's own status
   * follows by derivation, so there is no second call to make.
   */
  @Patch(":id/rounds/:rid/status")
  setRoundStatus(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id") id: string,
    @Param("rid") rid: string,
    @Body(new ZodBody(orderStatusSchema)) body: z.infer<typeof orderStatusSchema>,
  ) {
    return this.orders.setRoundStatus(user.id, bid, id, rid, body.status, body.printKot);
  }

  /**
   * Clears — or sets — the running-order flag on one order.
   *
   * The body carries a boolean both ways although only the clearing action
   * is on screen. A "make this running" button would ask staff to decide
   * what the word means, and the point of the flag is that the system
   * already knows; the symmetric route costs nothing and keeps the endpoint
   * honest about what it does.
   */
  @Patch(":id/running")
  setRunning(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id") id: string,
    @Body(new ZodBody(runningSchema)) body: { running: boolean },
  ) {
    return this.orders.setRunning(user.id, bid, id, body.running);
  }

  @Get(":id/events")
  events(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id") id: string,
  ) {
    return this.orders.listEvents(user.id, bid, id);
  }
}

/** An order taken at the table by whoever runs the shop, rather than by its QR. */
@Controller("businesses/:bid/tables/:tid/orders")
export class StaffOrderController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  place(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Body(new ZodBody(staffOrderSchema)) body: StaffOrderInput,
  ) {
    return this.orders.placeByStaff(user.id, bid, tid, body);
  }
}

/** Orders to take away. Everything else about one is done as for any order. */
@Controller("businesses/:bid/parcels")
export class ParcelsController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  place(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Body(new ZodBody(parcelOrderSchema)) body: ParcelOrderInput,
  ) {
    return this.orders.placeParcel(user.id, bid, body);
  }

  @Post(":id/rounds")
  add(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodBody(staffOrderSchema)) body: StaffOrderInput,
  ) {
    return this.orders.addToParcel(user.id, bid, id, body);
  }

  @Patch(":id/customer")
  setCustomer(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodBody(parcelCustomerSchema)) body: ParcelCustomer,
  ) {
    return this.orders.setCustomer(user.id, bid, id, body);
  }

  @Post(":id/payment")
  prepay(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodBody(markPaidSchema)) body: MarkPaidInput,
  ) {
    return this.orders.prepay(user.id, bid, id, body.mode);
  }

  @Post(":id/payment/undo")
  undoPrepay(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.orders.undoPrepay(user.id, bid, id);
  }
}
