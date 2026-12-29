"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PAYMENT_MODE_LABEL,
  canRoleSetStatus,
  deriveOrderStatus,
  formatMoney,
  type AccessRole,
  type OrderStatus,
  type PaymentMode,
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
  nextActionFor,
  showsMoney,
  statusLabel,
} from "@/lib/board-actions";
import { ProblemsStrip } from "@/components/printing/problems-strip";
import { problemForRound } from "@/lib/printing/problems";
import { useBill } from "@/lib/printing/use-bill";
import { usePrintProblems } from "@/lib/printing/use-print-problems";
import { PaySheet } from "@/components/sales/pay-sheet";
import type { Order, OrderRound } from "@/lib/types";

type Status = OrderStatus;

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
  if (status === "cancelled") return `${base} bg-[#FDF3F2] text-[#8C1D18]`;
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
  const [paying, setPaying] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Which column the phone is showing. Ignored from `sm:` up. */
  const [lane, setLane] = useState<Status>("placed");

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
   * Bills a table that the write before it has just closed.
   *
   * Strictly after that write, and only if it succeeded. A bill posted first
   * is a silent money bug in both directions: if the status write then fails
   * the table stays open with a bill frozen against it, and `generate_bill`
   * hands that same bill back unchanged forever.
   *
   * Posted after, the worst case is a closed table whose bill has not been
   * generated yet, and generating is idempotent. That is why a failure here
   * is swallowed rather than surfaced.
   */
  async function billIfClosed(order: Order, status: Status) {
    if (!current || status !== "completed") return;
    await api
      .post(`/businesses/${current.id}/orders/${order.id}/bill`)
      .catch(() => undefined);
  }

  /**
   * Closes the table: finish everything still live on it, or cancel the lot.
   * The API moves every live round, so a round left behind can no longer hold
   * the table open through the derivation.
   *
   * Marking an order served also bills it — after the write that closes it,
   * never before; see billIfClosed.
   */
  async function closeOrder(order: Order, status: "completed" | "cancelled") {
    if (!current) return;

    // Only cancelling asks. Serving is tapped constantly during a service,
    // and a dialog on it would be an obstacle rather than a safeguard.
    if (status === "cancelled") {
      const ok = await confirm({
        title: `Cancel table ${order.table.label}'s order?`,
        body: "The kitchen stops work on it and the diner is told it was cancelled. This cannot be undone.",
        confirmLabel: "Cancel order",
        cancelLabel: "Keep it",
      });
      if (!ok) return;
    }

    setBusy(busyKey(order.id));

    // From here until the write settles, no polled answer is trusted — see
    // lib/freshness.ts.
    const written = fresh.current.mutating();

    // Optimistic: "Served" should clear the table now, not after a round trip.
    setOrders((prev) => prev.filter((o) => o.id !== order.id));

    try {
      await api.patch(`/businesses/${current.id}/orders/${order.id}/status`, { status });
      await billIfClosed(order, status);
    } catch {
      // Swallowed on purpose: the reload below corrects an optimistic move
      // the server refused.
    } finally {
      written();
      setBusy(null);
      await load();
    }
  }

  /**
   * Settles an order with how it was paid.
   *
   * Offered only on orders that have already been served — paying an order
   * still on the board would take it off the pass before it was cooked. A 409
   * means another device got there first; the reload shows what happened.
   */
  async function markPaid(order: Order, mode: PaymentMode) {
    if (!current) return;
    setBusy(busyKey(order.id));
    const written = fresh.current.mutating();
    setCollect((prev) => prev.filter((o) => o.id !== order.id));
    try {
      await api.post(`/businesses/${current.id}/orders/${order.id}/paid`, { mode });
    } catch {
      // Swallowed: the reload below shows the order's real state.
    } finally {
      setPaying(null);
      written();
      setBusy(null);
      await load();
    }
  }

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

    setBusy(busyKey(order.id, round.id));
    const written = fresh.current.mutating();

    const rounds = order.rounds.map((r) =>
      r.id === round.id ? { ...r, status } : r,
    );
    const derived = deriveOrderStatus(rounds.map((r) => r.status));

    setOrders((prev) =>
      derived === "completed" || derived === "cancelled"
        ? prev.filter((o) => o.id !== order.id)
        : prev.map((o) => (o.id === order.id ? { ...o, rounds, status: derived } : o)),
    );

    try {
      await api.patch(
        `/businesses/${current.id}/orders/${order.id}/rounds/${round.id}/status`,
        { status },
      );
      // Serving the last live round closes the table, so this is the same
      // billing moment closeOrder has — strictly after the write.
      await billIfClosed(order, derived);
    } catch {
      // Swallowed on purpose: a refused move is corrected by the reload.
    } finally {
      written();
      setBusy(null);
      await load();
    }
  }

  /** For a KOT the kitchen has and has lost. One that never printed needs no asking. */
  async function reprint(order: Order, round: OrderRound) {
    const ok = await confirm({
      title: `Print KOT ${round.kotNumber} again?`,
      body: `Table ${order.table.label}. ${paper.machines === 1 ? "The copy is" : "Every printer PC prints a copy,"} marked as a reprint.`,
      confirmLabel: "Print again",
      tone: "normal",
    });
    if (ok) await paper.printAgain({ roundId: round.id }).catch(() => undefined);
  }

  const gridCols =
    "sm:grid sm:[grid-template-columns:repeat(var(--cols),minmax(0,1fr))] sm:gap-4 lg:gap-5";

  return (
    <div className="px-5 py-8 sm:px-6 sm:py-10 lg:px-10 lg:py-12">
      <header className="mb-6 flex items-baseline justify-between gap-4 sm:mb-8">
        <div>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
            Orders
          </h1>
          <p className="mt-1 text-[14.5px] text-muted">
            Updates every few seconds. Leave this open during service.
          </p>
        </div>
        <span className="tnum shrink-0 text-[13px] text-faint">
          {orders.length} open
        </span>
      </header>

      <ProblemsStrip
        problems={paper.problems}
        onPrintAgain={paper.printAgain}
        onDismiss={paper.dismiss}
      />

      {/* Over the board: Bill is pressed on whichever card is on screen. */}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-30 flex justify-center px-5 lg:bottom-6">
        {bill.notice && (
          <p className="animate-fade-in max-w-[440px] rounded-2xl border border-line bg-surface px-4 py-3 text-[14px] text-ink shadow-lift">
            {bill.notice}
          </p>
        )}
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
        <>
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

          <div style={{ "--cols": columns.length } as React.CSSProperties}>
            {/* Column headings, once, above all rows. */}
            <div className={cx("mb-2.5 hidden", gridCols)}>
              {columns.map((column) => (
                <h2
                  key={column.status}
                  className="flex items-baseline gap-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-faint"
                >
                  {column.title}
                  <span className="tnum text-ink">{counts.get(column.status) ?? 0}</span>
                </h2>
              ))}
            </div>

            <div className="space-y-3 sm:space-y-4">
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
                    return (
                      <div
                        key={column.status}
                        className={column.status === lane ? "block" : "hidden sm:block"}
                      >
                        <OrderCard
                          order={order}
                          rounds={rounds}
                          now={now}
                          currency={current.currency}
                          busy={busy}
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
                          onClose={() => void closeOrder(order, "completed")}
                          onCancel={() => void closeOrder(order, "cancelled")}
                          onBill={async () => {
                            setBusy(`${order.id}:bill`);
                            await bill.print(order);
                            setBusy(null);
                          }}
                          onBillPdf={() => void bill.pdf(order)}
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {collect.length > 0 && (
        <ToCollect
          orders={collect}
          currency={current.currency}
          busy={busy}
          onPay={setPaying}
        />
      )}

      {past.length > 0 && (
        <ServedToday
          orders={past}
          bill={bill}
          businessId={current.id}
          currency={current.currency}
          showMoney={showsMoney(role)}
        />
      )}

      {paying && (
        <PaySheet
          title={`Table ${paying.table.label} · #${paying.dailyNumber}`}
          total={paying.bill?.total ?? orderTotal(paying)}
          currency={current.currency}
          busy={busy === busyKey(paying.id)}
          current={paying.bill?.paymentMode ?? null}
          onPick={(mode) => void markPaid(paying, mode)}
          onClose={() => setPaying(null)}
        />
      )}
    </div>
  );
}

/** An order's total from its lines, for a bill that has not been cut yet. */
function orderTotal(order: Order): string {
  return String(
    order.items.reduce((sum, i) => sum + Number(i.unitPrice ?? 0) * i.quantity, 0),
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
  return (
    <section className="mt-10">
      <h2 className="flex items-baseline gap-2 border-t border-line pt-5 text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
        To collect
        <span className="tnum text-ink">{orders.length}</span>
      </h2>

      <ul className="mt-4 space-y-2">
        {orders.map((order) => (
          <li
            key={order.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-surface px-4 py-3"
          >
            <span className="text-[14px] font-medium">Table {order.table.label}</span>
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

/** Paper from the shop's printer, or either document as a file. */
type BillWanted = "bill" | "pdf" | "receipt";

/**
 * What has already gone out today.
 *
 * Kept out of the board on purpose — a served order is not work in progress
 * and would only crowd the columns staff are watching. But it has to be
 * reachable, because reprinting a bill is a normal thing to need later.
 */
function ServedToday({
  orders,
  businessId,
  currency,
  showMoney,
  bill,
}: {
  orders: Order[];
  bill: ReturnType<typeof useBill>;
  businessId: string;
  currency: string;
  showMoney: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function get(order: Order, what: BillWanted) {
    setBusy(`${order.id}:${what}`);
    await (what === "bill" ? bill.print(order) : bill.pdf(order, what === "receipt" ? "receipt" : "bill"));
    setBusy(null);
  }

  return (
    <section className="mt-10">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-baseline justify-between gap-3 border-t border-line pt-5 text-left"
      >
        <span className="text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
          Earlier today
          <span className="tnum ml-2 text-ink">{orders.length}</span>
        </span>
        <span className="text-[13px] text-muted">{open ? "Hide" : "Show"}</span>
      </button>

      {open && (
        <ul className="mt-4 space-y-2">
          {orders.map((order) => {
            const total = order.items.reduce(
              (sum, i) => sum + Number(i.unitPrice ?? 0) * i.quantity,
              0,
            );
            return (
              <ServedOrderRow
                key={order.id}
                order={order}
                total={total}
                currency={currency}
                businessId={businessId}
                busy={busy}
                showMoney={showMoney}
                onBill={get}
              />
            );
          })}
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
  total: number;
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
          <span className="text-[14px] font-medium">Table {order.table.label}</span>
          <span className="tnum text-[13px] text-faint">#{order.dailyNumber}</span>
          {order.status === "cancelled" ? (
            <span className="rounded-full bg-[#FDF3F2] px-2 py-0.5 text-[12px] font-medium text-[#8C1D18]">
              Cancelled
            </span>
          ) : (
            <span className="text-[13px] text-muted">
              {order.items.reduce((n, i) => n + i.quantity, 0)} items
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
            {formatMoney(String(total), currency)}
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
  onClose,
  onCancel,
  onBill,
  onBillPdf,
}: {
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
  onClose: () => void;
  onCancel: () => void;
  onBill: () => void;
  onBillPdf: () => void;
}) {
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

  const minutes = Math.max(0, Math.floor((now - new Date(order.placedAt).getTime()) / 60000));

  // Anything this order has in flight — enough to lock its buttons while it settles.
  const working = busy !== null && busy.startsWith(order.id);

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
    .reduce((sum, i) => sum + Number(i.unitPrice ?? 0) * i.quantity, 0);

  return (
    <article
      className={cx(
        "rounded-2xl border bg-surface p-4 shadow-card",
        order.isRunning ? "border-[color:var(--accent)] ring-1 ring-[color:var(--accent)]" : "border-line",
      )}
    >
      <header className="flex items-baseline justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpenTimeline((o) => !o)}
          aria-expanded={openTimeline}
          className="flex min-w-0 flex-1 items-baseline justify-between gap-3 text-left"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <h3 className="font-display text-[16px] font-semibold">
              Table {order.table.label}
            </h3>
            {order.isRunning && (
              <span className="shrink-0 rounded-full bg-[color:var(--accent)] px-2 py-0.5 text-[11px] font-semibold text-white">
                Running order
              </span>
            )}
          </span>
          <span className="tnum shrink-0 text-[13px] text-faint">
            #{order.dailyNumber} · {minutes === 0 ? "just now" : `${minutes}m`}
            <span aria-hidden className="ml-1.5">{openTimeline ? "▴" : "▾"}</span>
          </span>
        </button>
      </header>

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

      {rounds.map((round) => {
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
            <ul className="space-y-1">
              {round.items.map((item) => (
                <li key={item.id} className="flex items-baseline gap-2 text-[14px]">
                  <span className="tnum shrink-0 font-semibold">{item.quantity}×</span>
                  <span className="min-w-0 flex-1">
                    {item.nameSnapshot}
                    {item.variantSnapshot && (
                      <span className="text-muted"> · {item.variantSnapshot}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {unprinted ? (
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

      {(showMoney || primary || (solo && soloAction)) && (
        <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          {showMoney && (
            <span className="tnum text-[14px] font-semibold">
              {formatMoney(String(total), currency)}
            </span>
          )}
          <span className="flex flex-1 flex-wrap justify-end gap-1.5">
            {primary && canRoleSetStatus(role, order.status, "cancelled") && (
              <Button variant="ghost" size="sm" onClick={onCancel} disabled={working}>
                Cancel
              </Button>
            )}
            {primary && (
              <>
                <Button variant="ghost" size="sm" onClick={onBillPdf} disabled={working} title="Download the bill">
                  PDF
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onBill}
                  loading={busy === `${order.id}:bill`}
                  disabled={working}
                >
                  Bill
                </Button>
              </>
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
                onClick={onClose}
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