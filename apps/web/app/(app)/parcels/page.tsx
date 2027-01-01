"use client";

import { useEffect, useState } from "react";
import { formatMoney, sumQuantity } from "@menu/shared";
import { statusLabel } from "@/lib/board-actions";
import { isParcel, isPrepaid, placeIn, placeOf } from "@/lib/place";
import { useBill } from "@/lib/printing/use-bill";
import { usePrintProblems } from "@/lib/printing/use-print-problems";
import { orderAmount, standingItems, tableStatus } from "@/lib/table-status";
import type { Order, OrderRound } from "@/lib/types";
import { useConfirm } from "@/components/confirm";
import { ServedToday } from "@/components/order/served-today";
import { TakeOrder } from "@/components/order/take-order";
import { useOrderDesk } from "@/components/order/use-order-desk";
import { FloorTabs } from "@/components/parcels/floor-tabs";
import { PaidTag } from "@/components/parcels/parcel-tag";
import { ProblemsStrip } from "@/components/printing/problems-strip";
import { useSession } from "@/components/session";
import { STATUS_LOOK } from "@/components/tables/status-look";
import { TableOrder } from "@/components/tables/table-order";
import { useTableOrders } from "@/components/tables/use-table-orders";
import { Banner, Button, Empty, cx } from "@/components/ui";

/** Every parcel not finished with, each with its own order, status and bill. */
export default function ParcelsPage() {
  const { current } = useSession();
  const confirm = useConfirm();
  const live = useTableOrders(current?.id);
  const paper = usePrintProblems(current?.id);
  const bill = useBill(current?.id);
  const [viewing, setViewing] = useState<string | null>(null);
  /** A parcel to add to, or "new". */
  const [ordering, setOrdering] = useState<Order | "new" | null>(null);
  const [placed, setPlaced] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const desk = useOrderDesk({
    business: current,
    fresh: live.fresh,
    apply: live.apply,
    reload: live.reload,
    bill,
    onFinished: () => setViewing(null),
  });

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  if (!current) return null;
  const { parcels } = live;
  const viewed = parcels?.find((o) => o.id === viewing) ?? null;
  const finished = live.finished.filter(isParcel);

  function takeOrder(target: Order | "new") {
    setPlaced(null);
    setViewing(null);
    setOrdering(target);
  }

  async function reprint(order: Order, round: OrderRound) {
    const ok = await confirm({
      title: `Print KOT ${round.kotNumber} again?`,
      body: `${placeOf(order)}. The copy is marked as a reprint.`,
      confirmLabel: "Print again",
      tone: "normal",
    });
    if (ok) await paper.printAgain({ roundId: round.id }).catch(() => undefined);
  }

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 sm:px-6 sm:py-10 lg:px-10 lg:py-12">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">Parcels</h1>
          <p className="mt-1 text-[14px] text-muted">Orders to take away. Tap one to change it, bill it or hand it over.</p>
        </div>
        <Button variant="primary" onClick={() => takeOrder("new")}>
          + New parcel
        </Button>
      </header>
      <FloorTabs on="parcels" parcels={parcels?.length ?? null} />

      <div role="status">
        {placed && (
          <p className="mb-6 rounded-2xl border border-line bg-surface px-4 py-3 text-[14px] text-ink">{placed}</p>
        )}
      </div>
      {live.stale && (
        <div className="mb-6">
          <Banner>Could not refresh. These may be out of date.</Banner>
        </div>
      )}
      <ProblemsStrip problems={paper.problems} onPrintAgain={paper.printAgain} onDismiss={paper.dismiss} />

      {parcels === null ? (
        <div className="h-[140px] animate-pulse rounded-2xl bg-raised" />
      ) : parcels.length === 0 ? (
        <Empty title="No parcels right now" body="Tap + New parcel when someone orders to take away." />
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
          {parcels.map((order) => (
            <ParcelCard
              key={order.id}
              order={order}
              now={now}
              currency={current.currency}
              busy={desk.busy !== null && desk.busy.startsWith(order.id)}
              onOpen={() => setViewing(order.id)}
              onAdd={() => takeOrder(order)}
              onHandOver={() => void desk.closeTable(order)}
            />
          ))}
        </ul>
      )}

      {finished.length > 0 && (
        <ServedToday orders={finished} bill={bill} businessId={current.id} currency={current.currency} showMoney />
      )}

      {viewed && (
        <TableOrder
          businessId={current.id}
          desk={desk}
          machines={paper.machines}
          problems={paper.problems}
          onReprint={(order, round) => void reprint(order, round)}
          title={placeOf(viewed)}
          canAdd={viewed.status !== "completed" && !isPrepaid(viewed)}
          orders={[viewed]}
          currency={current.currency}
          onAdd={() => takeOrder(viewed)}
          // Escape reaches every sheet that is up; only the top one should go.
          onClose={() => {
            if (!desk.closing) setViewing(null);
          }}
        />
      )}

      {ordering && (
        <TakeOrder
          business={current}
          target={{ parcel: ordering === "new" ? null : ordering }}
          onClose={() => setOrdering(null)}
          onPlaced={(order, pay) => {
            setPlaced(`${placeOf(order)} has gone to the kitchen.`);
            setOrdering(null);
            void live.reload();
            if (pay) void desk.takePayment(order);
          }}
        />
      )}

      {desk.dialogs}
    </div>
  );
}

function ParcelCard({
  order,
  now,
  currency,
  busy,
  onOpen,
  onAdd,
  onHandOver,
}: {
  order: Order;
  now: number;
  currency: string;
  busy: boolean;
  onOpen: () => void;
  onAdd: () => void;
  onHandOver: () => void;
}) {
  const look = STATUS_LOOK[tableStatus(true, [order])];
  const handedOver = order.status === "completed";
  const prepaid = isPrepaid(order);
  const minutes = Math.max(0, Math.floor((now - Date.parse(order.placedAt)) / 60_000));
  const button =
    "spring h-10 min-w-0 flex-1 rounded-lg text-[13px] font-semibold disabled:opacity-45";
  return (
    <li className={cx("flex flex-col rounded-2xl border-2", look.card)}>
      <button
        type="button"
        aria-label={`Open ${placeIn(order)}`}
        onClick={onOpen}
        className="spring flex min-h-[112px] w-full flex-1 flex-col items-start rounded-2xl p-3 text-left hover:bg-[rgba(0,0,0,0.04)] dark:hover:bg-[rgba(255,255,255,0.05)]"
      >
        <span className="flex w-full items-baseline justify-between gap-2">
          <span className="tnum text-[20px] font-semibold leading-tight">#{order.dailyNumber}</span>
          <span className="tnum text-[12px]">{minutes === 0 ? "just now" : `${minutes}m`}</span>
        </span>
        {order.customerName && (
          <span className="block w-full truncate text-[15px] font-semibold">{order.customerName}</span>
        )}
        <span className="mt-1 flex min-h-4 items-center gap-1.5 text-[12px] font-semibold leading-tight">
          <span className={cx("size-2 shrink-0 rounded-full", look.dot)} />
          {handedOver ? "Handed over, not paid" : statusLabel(order.status)}
        </span>
        <span className="tnum mt-auto flex w-full items-center justify-between gap-2 pt-2 text-[15px] font-semibold">
          {formatMoney(orderAmount(order), currency)}
          {prepaid ? <PaidTag /> : <span className="text-[12px]">{sumQuantity(standingItems(order))} items</span>}
        </span>
      </button>
      <div className="flex gap-1.5 px-2 pb-2">
        {!handedOver && !prepaid && (
          <button
            type="button"
            aria-label={`Add to ${placeIn(order)}`}
            onClick={onAdd}
            className={cx(button, "bg-[var(--accent-soft)] text-[var(--accent-strong)] hover:bg-[var(--accent-mid)]")}
          >
            + Add
          </button>
        )}
        <button
          type="button"
          aria-label={handedOver ? `Record payment for ${placeIn(order)}` : `Hand over ${placeIn(order)}`}
          disabled={busy}
          onClick={onHandOver}
          className={cx(button, "border border-current hover:bg-[rgba(0,0,0,0.06)] dark:hover:bg-[rgba(255,255,255,0.08)]")}
        >
          {handedOver ? "Record payment" : "Hand over"}
        </button>
      </div>
    </li>
  );
}
