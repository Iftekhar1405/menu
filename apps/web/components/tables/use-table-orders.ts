import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { createFreshness } from "@/lib/freshness";
import { ordersByTable } from "@/lib/table-status";
import { parcelsInOrder } from "@/lib/place";
import type { Order } from "@/lib/types";

/**
 * What is happening at each table, polled at the order board's pace while the
 * page is on screen. `orders` is null until the first answer, so a table is
 * never called free before anyone has checked.
 */
export function useTableOrders(businessId: string | undefined) {
  const [state, setState] = useState<{
    businessId: string;
    orders: Map<string, Order[]>;
    /** What has been and gone today: paid, or cancelled. */
    finished: Order[];
  } | null>(null);
  const [stale, setStale] = useState(false);
  const fresh = useRef(createFreshness());

  const reload = useCallback(async () => {
    if (!businessId) return;
    const token = fresh.current.begin();
    try {
      const [open, unpaid, today] = await Promise.all([
        api.get<Order[]>(`/businesses/${businessId}/orders?scope=open`),
        api.get<Order[]>(`/businesses/${businessId}/orders?scope=collect`),
        api.get<Order[]>(`/businesses/${businessId}/orders?scope=today`),
      ]);
      if (!fresh.current.accepts(token)) return;
      setState({
        businessId,
        orders: ordersByTable(open, unpaid),
        finished: today
          .filter((o) => o.status === "paid" || o.status === "cancelled")
          .sort((a, b) => b.dailyNumber - a.dailyNumber),
      });
      setStale(false);
    } catch {
      // The last known answer stays up, marked as such. The next poll retries.
      if (fresh.current.accepts(token)) setStale(true);
    }
  }, [businessId]);

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void reload();
    };
    refresh();
    const poll = setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reload]);

  /** Puts a changed order in its place at once, or takes a finished one away. */
  const apply = useCallback((next: Order) => {
    setState((prev) => {
      if (!prev) return prev;
      const orders = new Map(prev.orders);
      const over = next.status === "paid" || next.status === "cancelled";
      const list = (orders.get(next.table.id) ?? []).flatMap((o) => (o.id !== next.id ? [o] : over ? [] : [next]));
      if (list.length > 0) orders.set(next.table.id, list);
      else orders.delete(next.table.id);
      return { ...prev, orders };
    });
  }, []);

  const mine = state?.businessId === businessId ? state : null;
  const parcels = useMemo(() => mine && parcelsInOrder(mine.orders.values()), [mine]);
  return { orders: mine?.orders ?? null, parcels, finished: mine?.finished ?? [], stale, reload, apply, fresh };
}
