"use client";

import Link from "next/link";
import { formatMoney } from "@menu/shared";
import { statusLabel } from "@/lib/board-actions";
import { orderAmount } from "@/lib/table-status";
import type { Order } from "@/lib/types";
import { Button, Sheet, SheetGrabber, cx } from "@/components/ui";

/** What a table has ordered and how far along it is. Read-only; the board does the moving. */
export function TableOrder({
  table,
  orders,
  currency,
  onAdd,
  onClose,
}: {
  table: { label: string; isActive: boolean };
  /** Null while nobody has answered yet. */
  orders: Order[] | null;
  currency: string;
  onAdd: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet label={`Current order for table ${table.label}`} onClose={onClose}>
      <SheetGrabber />
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 pb-4 pt-3 sm:pt-5">
        <h2 className="min-w-0 truncate font-display text-[17px] font-semibold text-ink">Table {table.label}</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {orders === null ? (
          <p className="text-[14px] text-faint">Loading…</p>
        ) : orders.length === 0 ? (
          <p className="py-6 text-center text-[14px] text-muted">
            {table.isActive ? "No order at this table right now." : "This table is paused and has no order."}
          </p>
        ) : (
          orders.map((order) => <OrderDetails key={order.id} order={order} currency={currency} />)
        )}
      </div>

      <footer className="flex items-center justify-end gap-3 border-t border-line px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3">
        {orders !== null && orders.length > 0 && (
          <Link
            href="/orders"
            className="mr-auto flex min-h-[44px] items-center text-[14px] font-medium text-ink underline underline-offset-2"
          >
            Open in Orders
          </Link>
        )}
        {table.isActive && (
          <Button variant="primary" onClick={onAdd}>
            + Add order
          </Button>
        )}
      </footer>
    </Sheet>
  );
}

function OrderDetails({ order, currency }: { order: Order; currency: string }) {
  const rounds = [...order.rounds].sort((a, b) => a.seq - b.seq);
  return (
    <section className="mb-6 last:mb-0">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-ink">Order #{order.dailyNumber}</h3>
        <span className="text-[13px] text-muted">
          {order.status === "completed" ? "Served, not paid" : `Since ${clock(order.placedAt)}`}
        </span>
      </div>

      {rounds.map((round) => {
        const cancelled = round.status === "cancelled";
        return (
          <div key={round.id} className="mt-3 rounded-xl border border-line px-3.5 py-3">
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <span className="tnum text-muted">
                Round {round.seq} · {clock(round.placedAt)}
              </span>
              <span className="font-semibold text-ink">{statusLabel(round.status)}</span>
            </div>
            <ul className="mt-2 space-y-1.5">
              {round.items.map((item) => (
                <li
                  key={item.id}
                  className={cx(
                    "flex justify-between gap-3 text-[14.5px]",
                    cancelled ? "text-muted line-through" : "text-ink",
                  )}
                >
                  <span className="min-w-0">
                    <span className="tnum font-semibold">{item.quantity} ×</span> {item.nameSnapshot}
                    {item.variantSnapshot && <span className="text-muted"> · {item.variantSnapshot}</span>}
                  </span>
                  {item.unitPrice !== undefined && (
                    <span className="tnum shrink-0 text-muted">
                      {formatMoney(String(Number(item.unitPrice) * item.quantity), currency)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      <div className="mt-3 flex justify-between text-[15px] font-semibold text-ink">
        <span>{order.status === "completed" ? "To pay" : "Total so far"}</span>
        <span className="tnum">{formatMoney(orderAmount(order), currency)}</span>
      </div>
    </section>
  );
}

function clock(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
