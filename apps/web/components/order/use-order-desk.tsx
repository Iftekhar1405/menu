"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EditOrderItemInput, OrderStatus, ParcelCustomer, PaymentMode } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import type { Freshness } from "@/lib/freshness";
import type { useBill } from "@/lib/printing/use-bill";
import { finishesOrder } from "@/lib/board-actions";
import { cancelQuestion } from "@/lib/cancel-question";
import { isParcel, placeIn } from "@/lib/place";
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
  const [payingFirst, setPayingFirst] = useState(false);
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
      body: `It comes off ${placeIn(order)}'s order and bill.`,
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

  /** The whole order, or one round of it that has not been served. */
  async function cancelOrder(order: Order) {
    const { round: only, ...ask } = cancelQuestion(order);
    const { ok, ticked, choice } = await confirmTick({
      ...ask,
      cancelLabel: "Keep it",
      tick: { label: "Print KOT", pref: "cancel-kot" },
    });
    if (!ok) return;
    const round = choice ?? only;
    await during(order.id, () =>
      write(round ? "cancel that round" : "cancel that order", async () =>
        // With everything else served, this leaves the order waiting for its bill.
        served(
          await api.patch<Order>(`${base}/${order.id}/${round ? `rounds/${round}/` : ""}status`, {
            status: "cancelled",
            printKot: ticked,
          }),
        ),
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

  const setCustomer = (order: Order, customer: ParcelCustomer) =>
    write("save that customer", () =>
      api.patch<Order>(`/businesses/${business?.id}/parcels/${order.id}/customer`, customer),
    );

  async function undoPayment(order: Order) {
    const { ok } = await confirmTick({
      title: `Undo the payment for ${placeIn(order)}?`,
      body: "It goes back to not paid, and can be changed or cancelled again. Give the money back yourself.",
      confirmLabel: "Undo payment",
      cancelLabel: "Keep it",
    });
    if (!ok) return;
    await during(order.id, () =>
      write("undo that payment", () =>
        api.post<Order>(`/businesses/${business?.id}/parcels/${order.id}/payment/undo`),
      ),
    );
  }

  /** Serving the last round is closing the table, and asks what closing asks. */
  const moveRound = (order: Order, round: OrderRound, status: OrderStatus) =>
    finishesOrder(order.rounds, round.id, status)
      ? closeTable(order)
      : during(`${order.id}:${round.id}`, () =>
          write("move that round", async () =>
            served(await api.patch<Order>(`${base}/${order.id}/rounds/${round.id}/status`, { status })),
          ),
        );

  const printKot = (order: Order, round: OrderRound) =>
    during(`${order.id}:${round.id}:kot`, () =>
      write("print that KOT", () => api.post<Order>(`${base}/${order.id}/rounds/${round.id}/kot`)),
    );

  /** Answers whether the bill got out. */
  const printBill = async (order: Order): Promise<boolean> => {
    let sent = false;
    await during(`${order.id}:bill`, async () => {
      sent = await bill.print(order);
    });
    return sent;
  };
  const billPdf = (order: Order) => during(`${order.id}:pdf`, () => bill.pdf(order));

  const closeTable = (order: Order) =>
    during(order.id, async () => {
      setError(null);
      setPayingFirst(false);
      setClosing(order);
    });

  /** The same dialog, for a parcel that stays with the kitchen once it is paid. */
  const takePayment = (order: Order) =>
    during(order.id, async () => {
      setError(null);
      setPayingFirst(true);
      setClosing(order);
    });

  async function finish(order: Order, print: boolean, run: () => Promise<Order>, over = true) {
    let ok = false;
    await during(order.id, async () => {
      ok = await write(over ? `close ${placeIn(order)}` : "take that payment", run);
    });
    if (!ok) return;
    setClosing(null);
    if (over) onFinished?.();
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
          payingFirst={payingFirst}
          onPaid={(mode: PaymentMode, print) =>
            void (payingFirst
              ? finish(
                  closing,
                  print,
                  () => api.post<Order>(`/businesses/${business.id}/parcels/${closing.id}/payment`, { mode }),
                  false,
                )
              : finish(closing, print, async () =>
                  (await api.post<{ order: Order }>(`${base}/${closing.id}/close`, { mode })).order,
                ))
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
    printKot, printBill, billPdf, closeTable, takePayment, undoPayment, setCustomer, dialogs,
  };
}
