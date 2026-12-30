"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EditOrderItemInput, OrderStatus, PaymentMode } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import type { Freshness } from "@/lib/freshness";
import type { useBill } from "@/lib/printing/use-bill";
import type { Order, OrderLine, OrderRound } from "@/lib/types";
import { useConfirmTick } from "@/components/confirm";
import { CloseTable } from "@/components/order/close-table";

export type OrderDesk = ReturnType<typeof useOrderDesk>;

/**
 * Everything the owner does to an order, for whichever page it is done from.
 *
 * The Tables page and the order board differ in how they lay orders out, and
 * in nothing else. Both hand over how to put a changed order on screen, and
 * get the actions and their dialogs back.
 */
export function useOrderDesk({
  business,
  fresh,
  apply,
  reload,
  bill,
  onFinished,
}: {
  business: { id: string; currency: string } | null | undefined;
  /** The page's own, so a poll already on its way cannot undo a change. */
  fresh: React.RefObject<Freshness>;
  apply: (order: Order) => void;
  reload: () => Promise<void>;
  bill: ReturnType<typeof useBill>;
  /** The order is closed, and whatever was showing it can go. */
  onFinished?: () => void;
}) {
  const confirmTick = useConfirmTick();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<Order | null>(null);
  const base = business ? `/businesses/${business.id}/orders` : "";

  // The page passes new functions on every render; the lines hold on to these.
  const page = useRef({ apply, reload });
  page.current = { apply, reload };

  useEffect(() => {
    if (!error) return;
    const gone = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(gone);
  }, [error]);

  const held = useRef(new Set<() => Promise<void>>());
  const saving = useRef(new Set<Promise<unknown>>());

  /** Registers a change not sent yet. Gives back how to let go of it. */
  const holdUntil = useCallback((save: () => Promise<void>) => {
    held.current.add(save);
    return () => void held.current.delete(save);
  }, []);

  /** Everything typed or tapped is with the server, so what follows sees it. */
  const settle = useCallback(async () => {
    await Promise.all([...held.current].map((save) => save()));
    await Promise.all([...saving.current]);
  }, []);

  /** One write. What came back goes on screen before a poll is trusted again. */
  const write = useCallback(
    async (what: string, run: () => Promise<Order | void>): Promise<boolean> => {
      const written = fresh.current.mutating();
      const task = (async () => {
        try {
          const order = await run();
          if (order) page.current.apply(order);
          setError(null);
          return true;
        } catch (err) {
          setError(err instanceof ApiError ? err.message : `Could not ${what}. Check the connection and try again.`);
          return false;
        } finally {
          written();
        }
      })();
      saving.current.add(task);
      const ok = await task;
      saving.current.delete(task);
      // Not waited for: the answer is already on screen.
      void page.current.reload().catch(() => undefined);
      return ok;
    },
    [fresh],
  );

  const editItem = useCallback(
    async (order: Order, item: OrderLine, change: EditOrderItemInput) => {
      await write(`change ${item.nameSnapshot}`, () =>
        api.patch<Order>(`${base}/${order.id}/items/${item.id}`, change),
      );
    },
    [base, write],
  );

  const during = async (key: string, run: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await settle();
      await run();
    } finally {
      setBusy(null);
    }
  };

  async function removeItem(order: Order, item: OrderLine) {
    const { ok, ticked } = await confirmTick({
      title: `Remove ${item.quantity} × ${item.nameSnapshot}?`,
      body: `It comes off table ${order.table.label}'s order and bill.`,
      confirmLabel: "Remove",
      cancelLabel: "Keep it",
      tick: { label: "Print KOT", pref: "cancel-kot" },
    });
    if (!ok) return;
    await during(order.id, () =>
      write(`remove ${item.nameSnapshot}`, () =>
        api.post<Order>(`${base}/${order.id}/items/${item.id}/remove`, { printKot: ticked }),
      ),
    );
  }

  async function cancelOrder(order: Order) {
    const { ok, ticked } = await confirmTick({
      title: `Cancel table ${order.table.label}'s order?`,
      body: "The kitchen stops work on it and the table is freed. This cannot be undone.",
      confirmLabel: "Cancel order",
      cancelLabel: "Keep it",
      tick: { label: "Print KOT", pref: "cancel-kot" },
    });
    if (!ok) return;
    await during(order.id, () =>
      write("cancel that order", () =>
        api.patch<Order>(`${base}/${order.id}/status`, { status: "cancelled", printKot: ticked }),
      ),
    );
  }

  const setNote = (order: Order, note: string | null) =>
    write("save that note", () => api.patch<Order>(`${base}/${order.id}/note`, { note }));

  /** Serving the last round finishes the table, which is when it is billed. */
  async function served(order: Order) {
    if (order.status === "completed") await api.post(`${base}/${order.id}/bill`).catch(() => undefined);
    return order;
  }

  const moveRound = (order: Order, round: OrderRound, status: OrderStatus) =>
    during(`${order.id}:${round.id}`, () =>
      write("move that round", async () =>
        served(await api.patch<Order>(`${base}/${order.id}/rounds/${round.id}/status`, { status })),
      ),
    );

  const printKot = (order: Order, round: OrderRound) =>
    during(`${order.id}:${round.id}:kot`, () =>
      write("print that KOT", () => api.post<Order>(`${base}/${order.id}/rounds/${round.id}/kot`)),
    );

  const printBill = (order: Order) => during(`${order.id}:bill`, () => bill.print(order));
  const billPdf = (order: Order) => during(`${order.id}:pdf`, () => bill.pdf(order));

  const closeTable = (order: Order) =>
    during(order.id, async () => {
      setError(null);
      setClosing(order);
    });

  async function finish(order: Order, print: boolean, run: () => Promise<Order>) {
    let ok = false;
    await during(order.id, async () => {
      ok = await write("close that table", run);
    });
    if (!ok) return;
    setClosing(null);
    onFinished?.();
    // After the table is closed, never instead of it: paper can be printed again.
    if (print) await bill.print(order);
  }

  const dialogs = (
    <>
      {closing && business && (
        <CloseTable
          businessId={business.id}
          order={closing}
          currency={business.currency}
          busy={busy === closing.id}
          error={error}
          onPaid={(mode: PaymentMode, print) =>
            void finish(closing, print, async () =>
              (await api.post<{ order: Order }>(`${base}/${closing.id}/close`, { mode })).order,
            )
          }
          onServed={(print) =>
            void finish(closing, print, async () =>
              served(await api.patch<Order>(`${base}/${closing.id}/status`, { status: "completed" })),
            )
          }
          onClose={() => setClosing(null)}
        />
      )}
      <div
        role="status"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-50 flex justify-center px-5 lg:bottom-6"
      >
        {(bill.notice || (error && !closing)) && (
          <p className="animate-fade-in max-w-[440px] rounded-2xl border border-line bg-surface px-4 py-3 text-[14px] text-ink shadow-lift">
            {error && !closing ? error : bill.notice}
          </p>
        )}
      </div>
    </>
  );

  return {
    busy, closing: closing !== null, holdUntil, editItem, removeItem, cancelOrder, setNote, moveRound,
    printKot, printBill, billPdf, closeTable, dialogs,
  };
}
