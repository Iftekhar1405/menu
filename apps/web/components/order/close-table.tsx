"use client";

import { useEffect, useState } from "react";
import { PAYMENT_MODES, PAYMENT_MODE_LABEL, formatMoney, type PaymentMode } from "@menu/shared";
import { api } from "@/lib/api-client";
import { usePrintPref } from "@/lib/print-pref";
import { orderAmount } from "@/lib/table-status";
import { isParcel, isPrepaid, placeIn } from "@/lib/place";
import type { Order } from "@/lib/types";
import { PrintTick } from "@/components/print-tick";
import { Button, Sheet, SheetGrabber } from "@/components/ui";

/**
 * Closing a table: how it was paid is the confirmation, so it is one tap to
 * open this and one to finish.
 */
export function CloseTable({
  businessId,
  order,
  currency,
  busy,
  error,
  payingFirst,
  onPaid,
  onServed,
  onClose,
}: {
  businessId: string;
  order: Order;
  currency: string;
  busy: boolean;
  error: string | null;
  /** Only taking the money: the order stays open. */
  payingFirst: boolean;
  onPaid: (mode: PaymentMode, printBill: boolean) => void;
  onServed: (printBill: boolean) => void;
  onClose: () => void;
}) {
  const [print, setPrint] = usePrintPref("bill");
  const [total, setTotal] = useState<string | null>(null);

  // The bill's own arithmetic: tax and service charge may be on top.
  useEffect(() => {
    let live = true;
    api
      .get<{ total: string }>(`/businesses/${businessId}/orders/${order.id}/bill/preview`)
      .then((b) => live && setTotal(b.total))
      .catch(() => live && setTotal(orderAmount(order)));
    return () => {
      live = false;
    };
    // Once, as it opens: a poll arriving behind the sheet must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, order.id]);

  const served = order.status === "completed";
  const waiting = order.rounds.some((r) => r.status === "placed");
  const parcel = isParcel(order);
  const prepaid = isPrepaid(order);
  const title = payingFirst
    ? `Take payment for ${placeIn(order)}`
    : `${parcel ? "Hand over" : "Close"} ${placeIn(order)}`;

  return (
    <Sheet label={title} onClose={busy ? () => undefined : onClose}>
      <SheetGrabber />
      <div className="overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] pt-4 sm:px-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-[17px] font-semibold text-ink">{title}</h2>
          <span className="tnum text-[13px] text-faint">#{order.dailyNumber}</span>
        </div>
        {parcel && order.customerName && <p className="mt-0.5 text-[14px] text-muted">{order.customerName}</p>}
        <p className="tnum mt-1 min-h-10 text-[30px] font-semibold tracking-tight text-ink" aria-label={prepaid ? "Paid" : "To pay"}>
          {total === null ? "…" : formatMoney(total, currency)}
        </p>
        {waiting && (
          <p className="mt-1 text-[13.5px] font-medium text-[#B3261E] dark:text-[#F2B8B5]">
            Includes a new round nobody has accepted yet.
          </p>
        )}

        <PrintTick className="mt-2" label="Print bill" checked={print} onChange={setPrint} />

        {prepaid ? (
          <>
            <p className="mb-3 mt-2 text-[13.5px] text-muted">
              Already paid · {PAYMENT_MODE_LABEL[order.bill!.paymentMode!]}
            </p>
            <Button variant="primary" className="h-16 w-full text-[16px]" disabled={busy} onClick={() => onServed(print)}>
              Handed over
            </Button>
          </>
        ) : (
        <>
        <p className="mb-2 mt-2 text-[13.5px] text-muted">Paid by</p>
        <div className="grid grid-cols-2 gap-3">
          {PAYMENT_MODES.map((mode) => (
            <Button
              key={mode}
              className="h-16 text-[16px]"
              disabled={busy || total === null}
              onClick={() => onPaid(mode, print)}
            >
              {PAYMENT_MODE_LABEL[mode]}
            </Button>
          ))}
        </div>
        </>
        )}
        {error && <p role="alert" className="mt-3 text-[14px] text-[#B3261E] dark:text-[#F2B8B5]">{error}</p>}
        <div className="mt-4 flex gap-2">
          <Button variant="ghost" className="flex-1" onClick={onClose} disabled={busy}>
            Not now
          </Button>
          {!served && !prepaid && !payingFirst && (
            <Button variant="ghost" className="flex-1" onClick={() => onServed(print)} disabled={busy}>
              {parcel ? "Handed over, pay later" : "Served, pay later"}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
