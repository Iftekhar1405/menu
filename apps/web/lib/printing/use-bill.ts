"use client";

import { useCallback, useEffect, useState } from "react";
import type { BillPrintResult } from "@menu/shared";
import { api, downloadFile } from "@/lib/api-client";
import { placeIn } from "@/lib/place";
import { billNotice } from "./bill";

/** `called` is for a page that knows the bill and not the order behind it. */
type Billed = { id: string } & (Parameters<typeof placeIn>[0] | { called: string });
const nameOf = (order: Billed) => ("called" in order ? order.called : placeIn(order));

/** An order's bill: on the shop's printer if it can be, as a PDF if not. Both answer whether it got out. */
export function useBill(businessId: string | undefined) {
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const gone = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(gone);
  }, [notice]);

  const pdf = useCallback(
    async (order: Billed, format: "bill" | "receipt" = "bill"): Promise<boolean> => {
      const path = `/businesses/${businessId}/orders/${order.id}/bill`;
      try {
        // Idempotent, and brings the bill up to date with the order.
        await api.post(path);
        await downloadFile(`${path}/pdf?format=${format}`, `${format}-${nameOf(order).replace(/[^\w-]+/g, "-")}.pdf`);
        return true;
      } catch {
        setNotice(`Could not get the bill for ${nameOf(order)}. Try again.`);
        return false;
      }
    },
    [businessId],
  );

  const print = useCallback(
    async (order: Billed): Promise<boolean> => {
      const sent = await api
        .post<BillPrintResult>(`/businesses/${businessId}/orders/${order.id}/bill/print`)
        .catch(() => null);
      if (sent) setNotice(billNotice(nameOf(order), sent));
      return sent && sent.sentTo !== null ? true : pdf(order);
    },
    [businessId, pdf],
  );

  return { notice, print, pdf };
}
