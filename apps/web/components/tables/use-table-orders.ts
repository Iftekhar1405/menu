import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { createFreshness } from "@/lib/freshness";
import { ordersByTable } from "@/lib/table-status";
import type { Order } from "@/lib/types";

/**
 * What is happening at each table, polled at the order board's pace while the
 * page is on screen. `orders` is null until the first answer, so a table is
 * never called free before anyone has checked.
 */
export function useTableOrders(businessId: string | undefined) {
  const [state, setState] = useState<{ businessId: string; orders: Map<string, Order[]> } | null>(null);
  const [stale, setStale] = useState(false);
  const fresh = useRef(createFreshness());

  const reload = useCallback(async () => {
    if (!businessId) return;
    const token = fresh.current.begin();
    try {
      const [open, unpaid] = await Promise.all([
        api.get<Order[]>(`/businesses/${businessId}/orders?scope=open`),
        api.get<Order[]>(`/businesses/${businessId}/orders?scope=collect`),
      ]);
      if (!fresh.current.accepts(token)) return;
      setState({ businessId, orders: ordersByTable(open, unpaid) });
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

  return { orders: state && state.businessId === businessId ? state.orders : null, stale, reload };
}
