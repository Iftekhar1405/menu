"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import {
  canRoleSetStatus,
  deriveOrderStatus,
  formatMoney,
  lineAmount,
  type AccessRole,
  type OrderStatus,
  type PrintProblem,
} from "@menu/shared";
import { api } from "@/lib/api-client";
import { createFreshness } from "@/lib/freshness";
import { useSession } from "@/components/session";
import { useConfirm } from "@/components/confirm";
import { Button, Empty, Segmented, cx } from "@/components/ui";
import { buildTimeline, type OrderEvent } from "@/lib/order-timeline";
import { OrderTimeline } from "@/components/order/timeline";
import {
  columnFor,
  columnsFor,
  finishesOrder,
  nextActionFor,
  showsMoney,
  statusLabel,
} from "@/lib/board-actions";
import { ProblemsStrip } from "@/components/printing/problems-strip";
import { problemForRound } from "@/lib/printing/problems";
import { isParcel, isPrepaid, placeOf } from "@/lib/place";
import { ParcelName } from "@/components/parcels/parcel-tag";
import { elapsed } from "@/lib/table-status";
import { useBill } from "@/lib/printing/use-bill";
import { usePrintProblems } from "@/lib/printing/use-print-problems";
import { InlineNote } from "@/components/order/inline-field";
import { KotAction } from "@/components/order/kot-action";
import { OrderLines } from "@/components/order/order-lines";
import { ServedToday, orderTotal } from "@/components/order/served-today";
import { useOrderDesk, type OrderDesk } from "@/components/order/use-order-desk";
import type { Order, OrderRound } from "@/lib/types";

type Status = OrderStatus;

/** What is currently being dragged across columns on the board. */
type ActiveDrag = {
  order: Order;
  rounds: OrderRound[];
  fromStatus: Status;
  targetStatus: Status;
  targetLabel: string;
};

/** One board row = one order (one table). Cells hold that order's rounds per column. */
type BoardRow = {
  order: Order;
  cells: Map<Status, OrderRound[]>;
  /** The leftmost column this order has a card in. Whole-table actions live there only. */
  primary: Status;
};

/**
 * The key identifying what is mid-write: an order on its own for a whole
 * -table action, an order and a round for a single round's. Prefixed with the
 * order id either way, so a card can tell at a glance that something of its
 * own is in flight.
 */
function busyKey(orderId: string, roundId?: string): string {
  return roundId ? `${orderId}:${roundId}` : orderId;
}

/**
 * A round's status chip.
 *
 * Tinted only where the tint earns its keep: a plated round so the pass can
 * see what is waiting to go out, and a cancelled one so nobody cooks it. The
 * rest are quiet, because on a card with three rounds the items are what
 * staff are reading.
 */
function chipClass(status: Status): string {
  const base =
    "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-[0.02em]";
  if (status === "cancelled") return `${base} bg-[#FDF3F2] text-[#8C1D18] dark:bg-[rgba(248,113,113,0.14)] dark:text-[#FCA5A5]`;
  if (status === "ready") return `${base} bg-[var(--accent-soft)] text-[var(--accent-strong)]`;
  return `${base} bg-[var(--raised)] text-muted`;
}

/**
 * The kitchen board.
 *
 * Polled every five seconds rather than pushed over a socket: a kitchen does
 * not need sub-second latency, and polling survives restaurant wifi dropping
 * out without any reconnection logic to get wrong. Worth revisiting only if a
 * business runs enough tables to make the request volume matter.
 *
 * Layout: one ROW per order (table), one COLUMN per status. Each round sits in
 * the column of its OWN status, so a table's rounds can be in different
 * columns at once, and advancing one round moves only that round's card.
 * Rounds of the same order that share a status are merged into one card.
 * Rows are ordered by when the order was placed (newest on top) and never by
 * activity, so a new round or a status change does not reshuffle the board.
 */
export default function OrdersPage() {
  const { current, me } = useSession();
  const confirm = useConfirm();
  const paper = usePrintProblems(current?.id);
  const bill = useBill(current?.id);
  const [orders, setOrders] = useState<Order[]>([]);
  const [past, setPast] = useState<Order[]>([]);
  /** Served, not settled — including yesterday's, which `past` never holds. */
  const [collect, setCollect] = useState<Order[]>([]);
  /** Orders expanded from their default collapsed state. */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Which column the phone is showing. Ignored from `sm:` up. */
  const [lane, setLane] = useState<Status>("placed");
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  /*
   * `me` is still null for a beat while the session loads. Defaulting the gap
   * to "owner" is cosmetic, not the access boundary: the API independently
   * refuses any write the real role cannot make and never sends a kitchen
   * caller a price. `platform_admin` falls into the same "owner" bucket.
   */
  const role: AccessRole = me?.role === "kitchen" ? "kitchen" : "owner";
  const columns = useMemo(() => columnsFor(role), [role]);

  /*
   * The board polls and also moves cards optimistically, which is several
   * ways for an old answer to arrive after a new one. Every read is stamped
   * and every write is announced, so a response the world has moved past is
   * dropped rather than applied — see lib/freshness.ts.
   */
  const fresh = useRef(createFreshness());

  const load = useCallback(async () => {
    if (!current) return;
    const token = fresh.current.begin();
    try {
      // Three scopes: the board shows what is still cooking, "To collect"
      // what has gone out unpaid, and the list below what is done with.
      // `collect` is till work, which the API refuses the kitchen outright —
      // so it is not asked for rather than asked for and 403'd every poll.
      const [open, today, toCollect] = await Promise.all([
        api.get<Order[]>(`/businesses/${current.id}/orders?scope=open`),
        api.get<Order[]>(`/businesses/${current.id}/orders?scope=today`),
        role === "owner"
          ? api.get<Order[]>(`/businesses/${current.id}/orders?scope=collect`)
          : Promise.resolve([] as Order[]),
      ]);
      if (!fresh.current.accepts(token)) return;
      setOrders(open);
      setCollect(toCollect.sort((a, b) => b.dailyNumber - a.dailyNumber));
      setPast(
        today
          .filter(
            (o) =>
              o.status === "completed" || o.status === "paid" || o.status === "cancelled",
          )
          .sort((a, b) => b.dailyNumber - a.dailyNumber),
      );
    } finally {
      setLoading(false);
    }
  }, [current, role]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 5000);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  const apply = useCallback((next: Order) => {
    const swap = (keep: boolean) => (prev: Order[]) =>
      keep ? prev.map((o) => (o.id === next.id ? next : o)) : prev.filter((o) => o.id !== next.id);
    const over = next.status === "paid" || next.status === "cancelled";
    setOrders(swap(!over && next.status !== "completed"));
    setCollect(swap(!over));
  }, []);
  const desk = useOrderDesk({ business: current, fresh, apply, reload: load, bill });

  /*
   * Rows: newest order first, ordered by placedAt only (never updatedAt) so a
   * round arriving or moving never moves the row.
   *
   * Each ROUND is placed by columnFor(role, [round.status]) — the same rule
   * the board always used, now applied per round instead of to the whole
   * order. Null means "this board has no column for it": for the kitchen
   * that is a round nobody has accepted yet, which is deliberately not
   * theirs to see (this is what stops an unaccepted round 2 leaking onto the
   * kitchen board next to an accepted round 1).
   */
  const rows = useMemo<BoardRow[]>(() => {
    const sorted = [...orders].sort(
      (a, b) =>
        new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime() ||
        b.dailyNumber - a.dailyNumber,
    );
    const out: BoardRow[] = [];
    for (const order of sorted) {
      const cells = new Map<Status, OrderRound[]>();
      const bySeq = [...order.rounds].sort((a, b) => a.seq - b.seq);
      for (const round of bySeq) {
        const col = columnFor(role, [round.status]);
        if (col === null) continue;
        const list = cells.get(col);
        if (list) list.push(round);
        else cells.set(col, [round]);
      }
      if (cells.size === 0) continue;
      const primary = columns.find((c) => cells.has(c.status))?.status;
      if (!primary) continue;
      out.push({ order, cells, primary });
    }
    return out;
  }, [orders, columns, role]);

  const counts = useMemo(() => {
    const map = new Map<Status, number>();
    for (const c of columns) map.set(c.status, 0);
    for (const row of rows) {
      for (const status of row.cells.keys()) {
        map.set(status, (map.get(status) ?? 0) + 1);
      }
    }
    return map;
  }, [rows, columns]);

  if (!current) return null;

  /**
   * Moves one round along, leaving its siblings where they are.
   *
   * The order's own status is not sent: the database derives it from every
   * round. The browser computes the same answer with the same function, so
   * only THIS round's card jumps column on the tap; the other rounds' cards
   * stay exactly where they are.
   */
  async function advanceRound(order: Order, round: OrderRound, status: Status) {
    if (!current) return;
    // The last one closes the table: how it was paid, and whether to print.
    if (finishesOrder(order.rounds, round.id, status)) return desk.closeTable(order);

    setBusy(busyKey(order.id, round.id));
    const written = fresh.current.mutating();

    const rounds = order.rounds.map((r) =>
      r.id === round.id ? { ...r, status } : r,
    );
    const derived = deriveOrderStatus(rounds.map((r) => r.status));

    setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, rounds, status: derived } : o)));

    try {
      await api.patch(
        `/businesses/${current.id}/orders/${order.id}/rounds/${round.id}/status`,
        { status },
      );
    } catch {
      // Swallowed on purpose: a refused move is corrected by the reload.
    } finally {
      written();
      setBusy(null);
      await load();
    }
  }

  /**
   * Moves every round in a dragged card forward to the next column.
   *
   * Applies optimistically so the card lands in the target column immediately,
   * then sends one PATCH per round (matching the API's per-round route).
   */
  async function advanceCardRounds(order: Order, cardRounds: OrderRound[], status: Status) {
    if (!current || cardRounds.length === 0) return;
    if (cardRounds.length === 1) return advanceRound(order, cardRounds[0]!, status);
    if (cardRounds.some((r) => finishesOrder(order.rounds, r.id, status))) {
      return desk.closeTable(order);
    }

    const ids = new Set(cardRounds.map((r) => r.id));
    setBusy(busyKey(order.id));
    const written = fresh.current.mutating();

    const rounds = order.rounds.map((r) => (ids.has(r.id) ? { ...r, status } : r));
    const derived = deriveOrderStatus(rounds.map((r) => r.status));
    setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, rounds, status: derived } : o)));

    try {
      await Promise.all(
        cardRounds.map((r) =>
          api.patch(
            `/businesses/${current.id}/orders/${order.id}/rounds/${r.id}/status`,
            { status },
          ),
        ),
      );
    } catch {
      // Swallowed on purpose: a refused move is corrected by the reload.
    } finally {
      written();
      setBusy(null);
      await load();
    }
  }

  function handleDragStart(event: DragStartEvent) {
    const data = event.active.data.current as
      | { order: Order; rounds: OrderRound[]; fromStatus: Status }
      | undefined;
    if (!data) return;
    const next = nextActionFor(role, data.fromStatus);
    if (!next || !columns.some((c) => c.status === next.status)) return;
    setActiveDrag({
      order: data.order,
      rounds: data.rounds,
      fromStatus: data.fromStatus,
      targetStatus: next.status,
      targetLabel: next.label,
    });
  }

  function handleDragEnd(event: DragEndEvent) {
    const drag = activeDrag;
    setActiveDrag(null);
    if (!drag || !event.over) return;
    if (event.over.id !== drag.targetStatus) return;
    void advanceCardRounds(drag.order, drag.rounds, drag.targetStatus);
  }

  /** For a KOT the kitchen has and has lost. One that never printed needs no asking. */
  async function reprint(order: Order, round: OrderRound) {
    const ok = await confirm({
      title: `Print KOT ${round.kotNumber} again?`,
      body: `${placeOf(order)}. ${paper.machines === 1 ? "The copy is" : "Every printer PC prints a copy,"} marked as a reprint.`,
      confirmLabel: "Print again",
      tone: "normal",
    });
    if (ok) await paper.printAgain({ roundId: round.id }).catch(() => undefined);
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  const allExpanded = rows.length > 0 && rows.every((r) => expanded.has(r.order.id));

  const gridCols =
    "sm:grid sm:[grid-template-columns:repeat(var(--cols),minmax(0,1fr))] sm:gap-3 lg:gap-4";

  return (
    <div
      data-fixed-header
      className="px-4 py-5 sm:px-5 sm:py-6 lg:flex lg:h-full lg:flex-col lg:overflow-hidden lg:px-6 lg:py-5"
    >
      <header className="mb-4 flex shrink-0 items-baseline justify-between gap-4 border-b border-line pb-3.5">
        <div className="min-w-0">
          <h1 className="text-[24px] font-semibold leading-tight tracking-tight sm:text-[28px]">
            Orders
          </h1>
          <p className="mt-0.5 text-[13.5px] text-muted">
            Updates every few seconds. Click a card&apos;s empty space to expand, or drag to the next column.
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-3">
          <span className="tnum text-[13px] text-faint">{orders.length} open</span>
          {rows.length > 0 && (
            <Button
              size="sm"
              onClick={() =>
                setExpanded(allExpanded ? new Set() : new Set(rows.map((r) => r.order.id)))
              }
            >
              {allExpanded ? "Collapse all" : "Expand all"}
            </Button>
          )}
        </span>
      </header>

      <div className="shrink-0">
        <ProblemsStrip
          problems={paper.problems}
          onPrintAgain={paper.printAgain}
          onDismiss={paper.dismiss}
        />
      </div>

      {loading ? (
        <p className="text-[14px] text-faint">Loading…</p>
      ) : orders.length === 0 && collect.length === 0 && past.length === 0 ? (
        <Empty
          title="No orders today"
          body="When someone scans a table card and orders, it appears here straight away."
        />
      ) : rows.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-[13.5px] text-faint">
          Nothing cooking right now.
        </p>
      ) : (
        <div className="scroll-quiet min-h-0 flex-1 lg:overflow-y-auto lg:pr-1">
          {/* Phone: one column at a time, chosen from a segmented control. */}
          <div className="mb-4 sm:hidden">
            <Segmented
              label="Order status"
              value={lane}
              onChange={setLane}
              options={columns.map((c) => ({
                value: c.status,
                label:
                  c.status === "placed" ? "New"
                  : c.status === "accepted" ? "Taken"
                  : c.status === "preparing" ? "Making"
                  : "Ready",
                badge: counts.get(c.status) ?? 0,
              }))}
            />
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            onDragStart={handleDragStart}
            onDragCancel={() => setActiveDrag(null)}
            onDragEnd={handleDragEnd}
          >
            <div style={{ "--cols": columns.length } as React.CSSProperties}>
              {/* Column headings, sticky inside the independently scrolling board. */}
              <div className={cx("sticky top-0 z-20 mb-2.5 hidden bg-paper pb-1.5 pt-1", gridCols)}>
                {columns.map((column) => (
                  <h2
                    key={column.status}
                    className={cx(
                      "spring flex items-baseline gap-2 rounded-lg px-1.5 py-0.5 text-[12.5px] font-semibold uppercase tracking-[0.12em]",
                      activeDrag?.targetStatus === column.status
                        ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                        : "text-faint",
                    )}
                  >
                    {column.title}
                    <span className="tnum text-ink">{counts.get(column.status) ?? 0}</span>
                  </h2>
                ))}
              </div>

              <div className="relative min-h-[240px] pb-4">
                {/* Full-height column drop zone overlay — shown only while dragging. */}
                <div
                  aria-hidden={!activeDrag}
                  className={cx(
                    "pointer-events-none absolute inset-0 z-10 hidden",
                    gridCols,
                    activeDrag && "sm:grid",
                  )}
                >
                  {columns.map((column) => {
                    const isTarget = activeDrag?.targetStatus === column.status;
                    return (
                      <ColumnDropZone
                        key={column.status}
                        status={column.status}
                        title={column.title}
                        active={isTarget}
                        label={isTarget ? `Drop to ${activeDrag.targetLabel.toLowerCase()}` : ""}
                      />
                    );
                  })}
                </div>

                <div className="space-y-2.5 sm:space-y-3">
                  {rows.map(({ order, cells, primary }) => (
                    <div
                      key={order.id}
                      // Phone: only rows with something in the active lane.
                      className={cx(gridCols, cells.has(lane) ? "grid" : "hidden sm:grid")}
                    >
                      {columns.map((column) => {
                        const rounds = cells.get(column.status);
                        if (!rounds) {
                          return <div key={column.status} className="hidden sm:block" />;
                        }
                        const next = nextActionFor(role, column.status);
                        const hasNextColumn =
                          next !== null && columns.some((c) => c.status === next.status);
                        const orderBusy = (busy ?? desk.busy) !== null && (busy ?? desk.busy)!.startsWith(order.id);
                        return (
                          <div
                            key={column.status}
                            className={column.status === lane ? "block" : "hidden sm:block"}
                          >
                            <DraggableOrderCard
                              order={order}
                              rounds={rounds}
                              columnStatus={column.status}
                              canDrag={hasNextColumn && !orderBusy}
                              now={now}
                              currency={current.currency}
                              busy={busy ?? desk.busy}
                              businessId={current.id}
                              role={role}
                              showMoney={showsMoney(role)}
                              primary={column.status === primary}
                              problems={paper.problems}
                              onReprint={paper.machines > 0 ? (round) => void reprint(order, round) : null}
                              onPrintAgain={(p) =>
                                void paper.printAgain({ eventId: p.eventId }).catch(() => undefined)
                              }
                              onAdvanceRound={(round, status) =>
                                void advanceRound(order, round, status)
                              }
                              onServeAll={() => void desk.closeTable(order)}
                              desk={role === "owner" ? desk : null}
                              folded={!expanded.has(order.id)}
                              onFold={() => toggleExpand(order.id)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <DragOverlay dropAnimation={null}>
              {activeDrag && (
                <DragCardPreview
                  drag={activeDrag}
                  currency={current.currency}
                  showMoney={showsMoney(role)}
                />
              )}
            </DragOverlay>
          </DndContext>
        </div>
      )}

      {(collect.length > 0 || past.length > 0) && (
        <div className="scroll-quiet mt-2 max-h-[34vh] shrink-0 overflow-y-auto border-t border-line pt-1.5">
          {collect.length > 0 && (
            <ToCollect
              orders={collect}
              currency={current.currency}
              busy={desk.busy}
              onPay={(order) => void desk.closeTable(order)}
            />
          )}

          {past.length > 0 && (
            <ServedToday
              orders={past}
              bill={bill}
              businessId={current.id}
              currency={current.currency}
              showMoney={showsMoney(role)}
              compact
            />
          )}
        </div>
      )}

      {desk.dialogs}
    </div>
  );
}

/**
 * Served, not settled.
 *
 * Its own section rather than a fifth board column: the board's columns are
 * rounds the kitchen is working, and a table waiting to pay has no round
 * left to move. It reaches a day back, so an order served at closing time is
 * still here the next morning — which "Earlier today" could never show.
 */
function ToCollect({
  orders,
  currency,
  busy,
  onPay,
}: {
  orders: Order[];
  currency: string;
  busy: string | null;
  onPay: (order: Order) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="py-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group flex h-[30px] w-full items-center justify-between gap-3 rounded-lg px-1 text-left hover:bg-hover"
      >
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
          To collect
          <span className="tnum ml-2 text-ink">{orders.length}</span>
        </h2>
        <span className="text-[13px] text-muted group-hover:text-ink">{open ? "Hide" : "Show"}</span>
      </button>

      <ul className="mt-4 space-y-2" hidden={!open}>
        {orders.map((order) => (
          <li
            key={order.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-surface px-4 py-3"
          >
            <span className="text-[14px] font-medium">{placeOf(order)}</span>
            <span className="tnum text-[13px] text-faint">#{order.dailyNumber}</span>
            <span className="tnum ml-auto text-[14px] font-semibold">
              {formatMoney(order.bill?.total ?? orderTotal(order), currency)}
            </span>
            <Button
              size="sm"
              loading={busy === busyKey(order.id)}
              onClick={() => onPay(order)}
            >
              Record payment
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One card = one order's rounds that currently share a column.
 *
 * `rounds` is only the subset sitting in this card's column; the rest of the
 * order's rounds are drawn as their own cards in their own columns. Rounds
 * that collide in a status are merged here, in seq order.
 *
 * Whole-table acts (Cancel, Serve all, Bill) live on the order's `primary`
 * card only — the leftmost one — so they are not repeated on every card.
 */
function ColumnDropZone({
  status,
  title,
  active,
  label,
}: {
  status: Status;
  title: string;
  active: boolean;
  label: string;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: status,
    disabled: !active,
  });

  if (!active) return <div ref={setNodeRef} />;

  return (
    <div
      ref={setNodeRef}
      aria-label={`Drop into ${title}`}
      className={cx(
        "spring flex h-full min-h-[200px] items-start justify-center rounded-2xl border-2 border-dashed p-3 pt-10",
        isOver
          ? "border-[var(--accent)] bg-[var(--accent-soft)]/85 shadow-lift ring-2 ring-[var(--accent)]"
          : "border-[var(--accent)]/70 bg-[var(--accent-soft)]/45",
      )}
    >
      <span
        className={cx(
          "rounded-full px-3 py-1 text-[12px] font-semibold shadow-card",
          isOver
            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
            : "bg-surface text-[var(--accent-strong)]",
        )}
      >
        {label}
      </span>
    </div>
  );
}

function DragCardPreview({
  drag,
  currency,
  showMoney,
}: {
  drag: ActiveDrag;
  currency: string;
  showMoney: boolean;
}) {
  const itemCount = drag.rounds
    .flatMap((r) => r.items)
    .reduce((sum, i) => sum + i.quantity, 0);
  const total = drag.rounds
    .flatMap((r) => r.items)
    .reduce((sum, i) => sum + lineAmount(i.unitPrice ?? 0, i.quantity), 0);

  return (
    <div className="w-[220px] rotate-[1.5deg] cursor-grabbing rounded-2xl border-2 border-[var(--accent)] bg-surface p-3.5 shadow-lift">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-display text-[15px] font-semibold text-ink">
          {placeOf(drag.order)}
        </span>
        {!isParcel(drag.order) && (
          <span className="tnum shrink-0 text-[12px] text-faint">#{drag.order.dailyNumber}</span>
        )}
      </div>
      <p className="mt-1 text-[12.5px] text-muted">
        {itemCount} item{itemCount === 1 ? "" : "s"}
        {showMoney && ` · ${formatMoney(String(total), currency)}`}
      </p>
      <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-strong)]">
        → {drag.targetLabel}
      </p>
    </div>
  );
}

type OrderCardProps = {
  order: Order;
  rounds: OrderRound[];
  now: number;
  currency: string;
  /** Whatever this board is mid-write on — see busyKey. */
  busy: string | null;
  businessId: string;
  role: AccessRole;
  showMoney: boolean;
  primary: boolean;
  problems: PrintProblem[];
  /** Null in a shop that prints nothing. */
  onReprint: ((round: OrderRound) => void) | null;
  onPrintAgain: (problem: PrintProblem) => void;
  onAdvanceRound: (round: OrderRound, status: Status) => void;
  onServeAll: () => void;
  /** The owner's hands on the order. Null for the kitchen, which only reads it. */
  desk: OrderDesk | null;
  folded: boolean;
  onFold: () => void;
};

function DraggableOrderCard({
  columnStatus,
  canDrag,
  ...props
}: OrderCardProps & { columnStatus: Status; canDrag: boolean }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `${props.order.id}:${columnStatus}`,
    data: { order: props.order, rounds: props.rounds, fromStatus: columnStatus },
    disabled: !canDrag,
  });

  const dragHandle = canDrag ? (
    <button
      type="button"
      {...attributes}
      {...listeners}
      title="Drag to next column"
      aria-label={`Drag ${placeOf(props.order)} to next column`}
      className="spring -ml-1 hidden h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-ink active:cursor-grabbing sm:flex"
    >
      <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
        <circle cx="2" cy="3" r="1.4" /><circle cx="8" cy="3" r="1.4" />
        <circle cx="2" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" />
        <circle cx="2" cy="13" r="1.4" /><circle cx="8" cy="13" r="1.4" />
      </svg>
    </button>
  ) : null;

  return (
    <div
      ref={setNodeRef}
      style={isDragging ? undefined : { transform: CSS.Translate.toString(transform) }}
      className={cx(isDragging && "opacity-35")}
    >
      <OrderCard {...props} dragHandle={dragHandle} />
    </div>
  );
}

function OrderCard({
  order,
  rounds,
  now,
  currency,
  busy,
  businessId,
  role,
  showMoney,
  primary,
  problems,
  onReprint,
  onPrintAgain,
  onAdvanceRound,
  onServeAll,
  desk,
  folded,
  onFold,
  dragHandle,
}: OrderCardProps & { dragHandle?: React.ReactNode }) {
  const [openTimeline, setOpenTimeline] = useState(false);
  const [events, setEvents] = useState<OrderEvent[] | null>(null);

  // Fetched on expand rather than embedded in the board's response: this
  // screen polls two scopes every five seconds.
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
  }, [openTimeline, businessId, order.id, order.status]);


  // Anything this order has in flight — enough to lock its buttons while it settles.
  const working = busy !== null && busy.startsWith(order.id);
  const prepaid = isPrepaid(order);

  /*
   * A single-round ORDER keeps the card it always had: no round heading, no
   * chip, one button in the footer. Once an order has more than one round,
   * every card shows its round numbers — even when it holds just one — so a
   * lone "Round 2" card is labelled as such.
   */
  const solo = order.rounds.length === 1 ? order.rounds[0]! : null;
  const soloAction = solo ? nextActionFor(role, solo.status) : null;

  const total = rounds
    .flatMap((r) => r.items)
    .reduce((sum, i) => sum + lineAmount(i.unitPrice ?? 0, i.quantity), 0);

  function onCardClick(e: React.MouseEvent<HTMLElement>) {
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea, label, [role="button"]')) return;
    onFold();
  }

  return (
    <article
      onClick={onCardClick}
      className={cx(
        "spring cursor-pointer rounded-2xl border bg-surface p-3 shadow-card hover:border-line-hover",
        order.isRunning ? "border-[color:var(--accent)] ring-1 ring-[color:var(--accent)]" : "border-line",
      )}
    >
      <header className="mb-1 flex items-start gap-1">
        {dragHandle}
        <button
          type="button"
          onClick={onFold}
          aria-expanded={!folded}
          className="spring flex min-h-9 min-w-0 flex-1 flex-col items-start gap-1 rounded-xl px-1.5 py-1 text-left hover:bg-hover"
        >
          <span className="flex w-full min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <h3 className="min-w-0 font-display text-[15.5px] font-semibold leading-snug">
              {isParcel(order) ? <ParcelName order={order} /> : placeOf(order)}
            </h3>
            <span className="tnum shrink-0 whitespace-nowrap text-[12px] text-faint">
              {!isParcel(order) && `#${order.dailyNumber} · `}{elapsed(Date.parse(order.placedAt), now)}
              <span aria-hidden className="ml-1">{folded ? "▾" : "▴"}</span>
            </span>
          </span>
          {order.isRunning && (
            <span className="shrink-0 rounded-full bg-[color:var(--accent)] px-2 py-0.5 text-[11px] font-semibold leading-tight text-[var(--accent-fg)]">
              Running order
            </span>
          )}
        </button>
      </header>

      {!folded && desk && (primary || order.note) && (
        <InlineNote
          label="order note"
          placeholder="+ Note for the whole order"
          note={order.note ?? null}
          onSave={(note) => void desk.setNote(order, note)}
        />
      )}
      {!desk && order.note && <p className="mt-2 text-[13.5px] font-medium">“{order.note}”</p>}

      {!folded && openTimeline && (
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

      {!folded && rounds.map((round) => {
        const action = solo ? null : nextActionFor(role, round.status);
        const unprinted = problemForRound(problems, round.id);
        const hasKot = round.status !== "placed" && round.status !== "cancelled";
        return (
          <section
            key={round.id}
            aria-label={solo ? undefined : `Round ${round.seq}`}
            className="mt-3"
          >
            {!solo && (
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--accent)]">
                  Round {round.seq}
                  <span className="tnum ml-1.5 font-medium normal-case tracking-normal text-faint">
                    KOT #{round.kotNumber}
                  </span>
                </p>
                <span data-testid={`round-${round.seq}-status`} className={chipClass(round.status)}>
                  {statusLabel(round.status)}
                </span>
              </div>
            )}
            <OrderLines order={order} items={round.items} currency={currency} desk={prepaid ? null : desk} />
            {desk && onReprint && (round.kotState === "changed" || round.kotState === "skipped") ? (
              <KotAction
                round={round}
                problem={unprinted}
                busy={busy === `${order.id}:${round.id}:kot`}
                onPrint={() => void desk.printKot(order, round)}
                onReprint={() => onReprint(round)}
              />
            ) : unprinted ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-[#FDF3F2] py-1 pl-3 pr-1 dark:bg-[rgba(179,38,30,0.12)]">
                <p className="min-w-0 text-[12.5px] text-[#8C1D18] dark:text-[#F2B8B5]">
                  <span className="font-semibold">KOT not printed</span>
                  {" · "}
                  {unprinted.machines.map((m) => m.name).join(", ")}
                </p>
                <Button size="sm" variant="ghost" onClick={() => onPrintAgain(unprinted)}>
                  Print again
                </Button>
              </div>
            ) : (
              onReprint &&
              hasKot && (
                <button
                  type="button"
                  onClick={() => onReprint(round)}
                  className="mt-1.5 min-h-8 text-[12.5px] text-faint underline-offset-2 hover:text-ink hover:underline"
                >
                  Print KOT again
                </button>
              )
            )}
            {action && (
              <div className="mt-2 flex justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy === busyKey(order.id, round.id)}
                  disabled={working}
                  onClick={() => onAdvanceRound(round, action.status)}
                >
                  {action.label}
                </Button>
              </div>
            )}
          </section>
        );
      })}

      {!folded && (
        <button
          type="button"
          onClick={() => setOpenTimeline((o) => !o)}
          aria-expanded={openTimeline}
          className="mt-1 min-h-9 text-[12.5px] text-faint underline-offset-2 hover:text-ink hover:underline"
        >
          {openTimeline ? "Hide history" : "Show history"}
        </button>
      )}

      {(showMoney || primary || (solo && soloAction)) && (
        <footer className={cx("flex flex-wrap items-center justify-between gap-1.5 border-t border-line", folded ? "mt-2 pt-2" : "mt-3 pt-2.5")}>
          {showMoney && (
            <span className="tnum text-[14px] font-semibold">
              {formatMoney(String(total), currency)}
            </span>
          )}
          {primary && desk && (
              <span className="ml-auto flex gap-0.5">
                <Button variant="ghost" size="sm" className="h-8 px-2 text-[12px]" onClick={() => void desk.billPdf(order)} disabled={working} title="Download the bill">
                  PDF
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-[12px]"
                  onClick={() => void desk.printBill(order)}
                  loading={busy === `${order.id}:bill`}
                  disabled={working}
                >
                  Bill
                </Button>
              </span>
          )}
          {/* Compact row when buttons fit; wraps neatly on narrower columns. */}
          <span className="flex w-full flex-wrap gap-1.5 [&>*]:min-w-[68px] [&>*]:flex-1 [&>*]:whitespace-nowrap [&>*]:px-2">
            {primary && !prepaid && canRoleSetStatus(role, order.status, "cancelled") && (
              <Button variant="danger" size="sm" onClick={() => void desk?.cancelOrder(order)} disabled={working}>
                Cancel
              </Button>
            )}
            {primary && desk && (
              <Button size="sm" onClick={() => void desk.closeTable(order)} disabled={working}>
                {isParcel(order) ? "Hand over" : "Close table"}
              </Button>
            )}
            {solo && soloAction && (
              <Button
                variant="primary"
                size="sm"
                loading={busy === busyKey(order.id, solo.id)}
                disabled={working}
                onClick={() => onAdvanceRound(solo, soloAction.status)}
              >
                {soloAction.label}
              </Button>
            )}
            {/* Whole-table act: only where it says more than the round buttons. */}
            {primary && !solo && canRoleSetStatus(role, order.status, "completed") && (
              <Button
                variant="primary"
                size="sm"
                loading={busy === busyKey(order.id)}
                disabled={working}
                onClick={onServeAll}
              >
                Serve all
              </Button>
            )}
          </span>
        </footer>
      )}
    </article>
  );
}