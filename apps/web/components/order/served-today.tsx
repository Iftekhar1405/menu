"use client";

import { useEffect, useState } from "react";
import { PAYMENT_MODE_LABEL, formatMoney, lineAmount, sumQuantity } from "@menu/shared";
import { api } from "@/lib/api-client";
import { buildTimeline, type OrderEvent } from "@/lib/order-timeline";
import type { useBill } from "@/lib/printing/use-bill";
import { placeOf } from "@/lib/place";
import { standingItems } from "@/lib/table-status";
import type { Order } from "@/lib/types";
import { OrderTimeline } from "@/components/order/timeline";
import { Button } from "@/components/ui";

/** An order's total from its lines, for one with no bill to read it off. */
export function orderTotal(order: Order): string {
  // An order cancelled whole still says what it came to.
  const items = order.status === "cancelled" ? order.items : standingItems(order);
  return String(items.reduce((sum, i) => sum + lineAmount(i.unitPrice ?? 0, i.quantity), 0));
}

/** Paper from the shop's printer, or either document as a file. */
type BillWanted = "bill" | "pdf" | "receipt";

/**
 * What has already gone out today.
 *
 * Kept out of the board on purpose — a served order is not work in progress
 * and would only crowd the columns staff are watching. But it has to be
 * reachable, because reprinting a bill is a normal thing to need later.
 */
export function ServedToday({
  orders,
  businessId,
  currency,
  showMoney,
  bill,
  compact = false,
}: {
  orders: Order[];
  bill: ReturnType<typeof useBill>;
  businessId: string;
  currency: string;
  showMoney: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function get(order: Order, what: BillWanted) {
    setBusy(`${order.id}:${what}`);
    await (what === "bill" ? bill.print(order) : bill.pdf(order, what === "receipt" ? "receipt" : "bill"));
    setBusy(null);
  }

  return (
    <section className={compact ? "py-0.5" : "mt-10"}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={
          compact
            ? "group flex h-[30px] w-full items-center justify-between gap-3 rounded-lg px-1 text-left hover:bg-hover"
            : "group flex w-full items-baseline justify-between gap-3 border-t border-line pt-5 text-left"
        }
      >
        <span className="text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
          Earlier today
          <span className="tnum ml-2 text-ink">{orders.length}</span>
        </span>
        <span className="text-[13px] text-muted group-hover:text-ink">{open ? "Hide" : "Show"}</span>
      </button>

      {open && (
        <ul className="mt-4 space-y-2">
          {orders.map((order) => (
              <ServedOrderRow
                key={order.id}
                order={order}
                total={order.bill?.total ?? orderTotal(order)}
                currency={currency}
                businessId={businessId}
                busy={busy}
                showMoney={showMoney}
                onBill={get}
              />
          ))}
        </ul>
      )}
    </section>
  );
}

function ServedOrderRow({
  order,
  total,
  currency,
  businessId,
  busy,
  showMoney,
  onBill,
}: {
  order: Order;
  total: string;
  currency: string;
  businessId: string;
  busy: string | null;
  showMoney: boolean;
  onBill: (order: Order, what: BillWanted) => void;
}) {
  const [openTimeline, setOpenTimeline] = useState(false);
  const [events, setEvents] = useState<OrderEvent[] | null>(null);

  useEffect(() => {
    if (!openTimeline) return;
    let live = true;
    void api
      .get<OrderEvent[]>(`/businesses/${businessId}/orders/${order.id}/events`)
      .then((rows) => live && setEvents(rows))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [openTimeline, businessId, order.id]);

  return (
    <li className="rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          onClick={() => setOpenTimeline((o) => !o)}
          aria-expanded={openTimeline}
          className="flex min-w-0 flex-1 items-center gap-4 text-left"
        >
          <span className="text-[14px] font-medium">{placeOf(order)}</span>
          <span className="tnum text-[13px] text-faint">#{order.dailyNumber}</span>
          {order.status === "cancelled" ? (
            <span className="rounded-full bg-[#FDF3F2] px-2 py-0.5 text-[12px] font-medium text-[#8C1D18] dark:bg-[rgba(248,113,113,0.14)] dark:text-[#FCA5A5]">
              Cancelled
            </span>
          ) : (
            <span className="text-[13px] text-muted">
              {sumQuantity(standingItems(order))} items
            </span>
          )}
          {order.bill?.paymentMode && (
            <span className="rounded-full bg-raised px-2 py-0.5 text-[12px] font-medium text-muted">
              {PAYMENT_MODE_LABEL[order.bill.paymentMode]}
            </span>
          )}
          <span className="ml-auto text-[13px] text-muted">{openTimeline ? "▴" : "▾"}</span>
        </button>
        {showMoney && (
          <span className="tnum text-[14px] font-semibold">
            {formatMoney(total, currency)}
          </span>
        )}
        {(order.status === "completed" || order.status === "paid") && (
          <span className="flex gap-1.5">
            <Button
              size="sm"
              loading={busy === `${order.id}:bill`}
              onClick={() => onBill(order, "bill")}
            >
              Bill
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === `${order.id}:pdf`}
              onClick={() => onBill(order, "pdf")}
              title="Download the bill"
            >
              PDF
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === `${order.id}:receipt`}
              onClick={() => onBill(order, "receipt")}
            >
              Receipt
            </Button>
          </span>
        )}
      </div>

      {openTimeline && (
        <div className="mt-3 border-t border-line pt-3">
          {events === null ? (
            <p className="text-[12.5px] text-faint">Loading…</p>
          ) : (
            <OrderTimeline
              steps={buildTimeline(events, {
                status: order.status,
                showUpcoming: false,
              })}
              tone="staff"
              showGaps
            />
          )}
        </div>
      )}
    </li>
  );
}
