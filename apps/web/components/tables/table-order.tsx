"use client";

import { useEffect, useRef, useState } from "react";
import { PAYMENT_MODE_LABEL, canRoleSetStatus, formatMoney, type PrintProblem } from "@menu/shared";
import { api } from "@/lib/api-client";
import { nextActionFor, statusLabel } from "@/lib/board-actions";
import { buildTimeline, type OrderEvent } from "@/lib/order-timeline";
import { problemForRound } from "@/lib/printing/problems";
import { orderAmount } from "@/lib/table-status";
import { isParcel, isPrepaid } from "@/lib/place";
import type { Order } from "@/lib/types";
import { PaidTag } from "@/components/parcels/parcel-tag";
import { InlineNote } from "@/components/order/inline-field";
import { KotAction } from "@/components/order/kot-action";
import { OrderLines } from "@/components/order/order-lines";
import { OrderTimeline } from "@/components/order/timeline";
import type { OrderDesk } from "@/components/order/use-order-desk";
import { Button, Sheet, SheetGrabber } from "@/components/ui";

/** A table's order, and everything there is to do to it. */
export function TableOrder({
  businessId,
  title,
  canAdd,
  occupied,
  orders,
  currency,
  desk,
  machines,
  problems,
  onReprint,
  onAdd,
  onClose,
}: {
  businessId: string;
  /** What it is headed with: "Table 4", "Parcel #12". */
  title: string;
  /** Paused tables take no orders, and a paid parcel no more dishes. */
  canAdd: boolean;
  /** How long the table has been taken: "42 min". */
  occupied?: string;
  /** Null while nobody has answered yet. */
  orders: Order[] | null;
  currency: string;
  desk: OrderDesk;
  /** How many printer PCs there are. With none, nothing is said about KOTs. */
  machines: number;
  problems: PrintProblem[];
  onReprint: (order: Order, round: Order["rounds"][number]) => void;
  onAdd: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet label={`Current order for ${title.replace(/^[TP]/, (c) => c.toLowerCase())}`} onClose={onClose} className="sm:max-w-[600px]">
      <SheetGrabber />
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 pb-3 pt-3 sm:pt-4">
        <div className="min-w-0">
          <h2 className="truncate font-display text-[18px] font-semibold text-ink">{title}</h2>
          {occupied && <p className="tnum text-[13px] text-muted">Occupied · {occupied}</p>}
        </div>
        <span className="flex gap-2">
          {canAdd && (
            <Button size="sm" onClick={onAdd}>
              + Add order
            </Button>
          )}
          {/* A cross, not the word: here "Close" is what you do to a table. */}
          <Button size="sm" variant="ghost" aria-label="Close" onClick={onClose}>
            ✕
          </Button>
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {orders === null ? (
          <p className="px-5 py-4 text-[14px] text-faint">Loading…</p>
        ) : orders.length === 0 ? (
          <p className="px-5 py-10 text-center text-[14px] text-muted">
            {canAdd ? "No order at this table right now." : "This table is paused and has no order."}
          </p>
        ) : (
          orders.map((order) => (
            <OrderDetails
              key={order.id}
              businessId={businessId}
              order={order}
              currency={currency}
              desk={desk}
              machines={machines}
              problems={problems}
              onReprint={onReprint}
              onBilled={onClose}
            />
          ))
        )}
      </div>
    </Sheet>
  );
}

function OrderDetails({
  businessId,
  order,
  currency,
  desk,
  machines,
  problems,
  onReprint,
  onBilled,
}: {
  businessId: string;
  order: Order;
  currency: string;
  desk: OrderDesk;
  machines: number;
  problems: PrintProblem[];
  onReprint: (order: Order, round: Order["rounds"][number]) => void;
  onBilled: () => void;
}) {
  // Shut by hand while the bill was on its way, and perhaps another table opened.
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => {
      showing.current = false;
    };
  }, []);

  async function billAndClose() {
    const sent = await desk.printBill(order);
    // One that failed leaves the window up to try again from.
    if (sent && showing.current) onBilled();
  }

  // An emptied round of a served order has nothing left to say.
  const rounds = [...order.rounds].filter((r) => r.items.length > 0).sort((a, b) => a.seq - b.seq);
  const working = desk.busy !== null && desk.busy.startsWith(order.id);
  const served = order.status === "completed";
  const parcel = isParcel(order);
  const prepaid = isPrepaid(order);

  return (
    <section aria-label={`Order #${order.dailyNumber}`} className="border-b-4 border-line last:border-b-0">
      <div className="px-5 pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-[15px] font-semibold text-ink">Order #{order.dailyNumber}</h3>
          <span className="text-[13px] text-muted">
            {served ? (parcel ? "Handed over, not paid" : "Served, not paid") : `Since ${clock(order.placedAt)}`}
          </span>
        </div>
        {parcel && !served && (
          <div className="flex flex-wrap items-center gap-x-4">
            <InlineNote
              label="customer name"
              placeholder="+ Customer name"
              note={order.customerName ?? null}
              onSave={(name) => void desk.setCustomer(order, { customerName: name })}
            />
            <InlineNote
              label="customer phone"
              placeholder="+ Phone"
              note={order.customerPhone ?? null}
              onSave={(phone) => void desk.setCustomer(order, { customerPhone: phone })}
            />
          </div>
        )}
        {prepaid && (
          <div className="my-2 flex items-center justify-between gap-2 rounded-xl bg-raised py-1 pl-3 pr-1">
            <p className="flex min-w-0 items-center gap-2 text-[13px] text-ink">
              <PaidTag /> {PAYMENT_MODE_LABEL[order.bill!.paymentMode!]}. To change the dishes, undo the payment.
            </p>
            <Button size="sm" variant="ghost" disabled={working} onClick={() => void desk.undoPayment(order)}>
              Undo payment
            </Button>
          </div>
        )}
        <InlineNote
          label="order note"
          placeholder="+ Note for the whole order"
          note={order.note ?? null}
          onSave={(note) => void desk.setNote(order, note)}
        />

        {rounds.map((round) => {
          const cancelled = round.status === "cancelled";
          const action = nextActionFor("owner", round.status);
          return (
            <div key={round.id} className="mt-2 rounded-xl border border-line px-3.5 pb-2 pt-2.5">
              <div className="flex min-h-9 items-center justify-between gap-3 text-[12.5px]">
                <span className="tnum text-muted">
                  Round {round.seq} · {clock(round.placedAt)}
                </span>
                <span className="flex items-center gap-2.5">
                  <span className="font-semibold text-ink">{statusLabel(round.status)}</span>
                  {action && (
                    <Button
                      size="sm"
                      loading={desk.busy === `${order.id}:${round.id}`}
                      disabled={working}
                      onClick={() => void desk.moveRound(order, round, action.status)}
                    >
                      {action.label}
                    </Button>
                  )}
                </span>
              </div>
              <OrderLines
                order={order}
                items={round.items}
                currency={currency}
                desk={cancelled || prepaid ? null : desk}
                struck={cancelled}
              />
              {machines > 0 && (
                <KotAction
                  round={round}
                  problem={problemForRound(problems, round.id)}
                  busy={desk.busy === `${order.id}:${round.id}:kot`}
                  onPrint={() => void desk.printKot(order, round)}
                  onReprint={() => onReprint(order, round)}
                />
              )}
            </div>
          );
        })}
        <Timeline businessId={businessId} order={order} />
      </div>

      <footer className="sticky bottom-0 mt-2 border-t border-line bg-surface px-5 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] pt-3">
        <div className="mb-2.5 flex items-baseline justify-between text-ink">
          <span className="text-[14px]">{prepaid ? "Paid" : served ? "To pay" : "Total so far"}</span>
          <span className="tnum text-[20px] font-semibold">{formatMoney(orderAmount(order), currency)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!prepaid && canRoleSetStatus("owner", order.status, "cancelled") && (
            <Button variant="danger" disabled={working} onClick={() => void desk.cancelOrder(order)}>
              {parcel ? "Cancel parcel" : "Cancel order"}
            </Button>
          )}
          <Button
            loading={desk.busy === `${order.id}:bill`}
            disabled={working}
            onClick={() => void billAndClose()}
          >
            Bill and close
          </Button>
          <Button
            variant="ghost"
            title="Download the bill"
            loading={desk.busy === `${order.id}:pdf`}
            disabled={working}
            onClick={() => void desk.billPdf(order)}
          >
            PDF
          </Button>
          {parcel && !served && !prepaid && (
            <Button disabled={working} onClick={() => void desk.takePayment(order)}>
              Take payment
            </Button>
          )}
          <Button
            variant="primary"
            className="min-w-[8.5rem] flex-1"
            disabled={working}
            onClick={() => void desk.closeTable(order)}
          >
            {!parcel ? "Close table" : served ? "Record payment" : "Hand over"}
          </Button>
        </div>
      </footer>
    </section>
  );
}

function Timeline({ businessId, order }: { businessId: string; order: Order }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<OrderEvent[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void api
      .get<OrderEvent[]>(`/businesses/${businessId}/orders/${order.id}/events`)
      .then((rows) => live && setEvents(rows))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, businessId, order]);

  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="min-h-10 text-[13px] text-muted underline-offset-2 hover:underline"
      >
        {open ? "Hide history" : "Show history"}
      </button>
      {open &&
        (events === null ? (
          <p className="pb-2 text-[12.5px] text-faint">Loading…</p>
        ) : (
          <OrderTimeline
            steps={buildTimeline(events, { status: order.status, showUpcoming: false })}
            tone="staff"
            showGaps
          />
        ))}
    </div>
  );
}

function clock(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
