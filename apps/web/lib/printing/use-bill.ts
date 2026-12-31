"use client";

import { useCallback, useEffect, useState } from "react";
import type { BillPrintResult } from "@menu/shared";
import { api, downloadFile } from "@/lib/api-client";
import { placeIn } from "@/lib/place";
import { billNotice } from "./bill";

type Billed = Parameters<typeof placeIn>[0] & { id: string };

/** An order's bill: on the shop's printer if it can be, as a PDF if not. */
export function useBill(businessId: string | undefined) {
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const gone = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(gone);
  }, [notice]);

  const pdf = useCallback(
    async (order: Billed, format: "bill" | "receipt" = "bill") => {
      const path = `/businesses/${businessId}/orders/${order.id}/bill`;
      try {
        // Idempotent, and brings the bill up to date with the order.
        await api.post(path);
        await downloadFile(`${path}/pdf?format=${format}`, `${format}-${placeIn(order).replace(/[^\w-]+/g, "-")}.pdf`);
      } catch {
        setNotice(`Could not get the bill for ${placeIn(order)}. Try again.`);
      }
    },
    [businessId],
  );

  const print = useCallback(
    async (order: Billed) => {
      const sent = await api
        .post<BillPrintResult>(`/businesses/${businessId}/orders/${order.id}/bill/print`)
        .catch(() => null);
      if (sent) setNotice(billNotice(placeIn(order), sent));
      if (!sent || sent.sentTo === null) await pdf(order);
    },
    [businessId, pdf],
  );

  return { notice, print, pdf };
}
