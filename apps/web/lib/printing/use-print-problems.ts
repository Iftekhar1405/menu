"use client";

import { useCallback, useEffect, useState } from "react";
import type { PrintProblemsResponse, PrintRequestInput } from "@menu/shared";
import { api } from "@/lib/api-client";

const NONE: PrintProblemsResponse = { machines: 0, problems: [] };

/**
 * What did not print, kept up to date beside the board.
 *
 * Apart from the orders on purpose: paper is the kitchen's spare copy, and
 * trouble finding out about it must never hold up the orders themselves.
 */
export function usePrintProblems(businessId: string | undefined) {
  const [state, setState] = useState(NONE);

  const load = useCallback(async () => {
    if (!businessId) return;
    await api
      .get<PrintProblemsResponse>(`/businesses/${businessId}/print-problems`)
      // The last answer stands until there is another.
      .then(setState, () => undefined);
  }, [businessId]);

  useEffect(() => {
    setState(NONE);
    void load();
    const poll = setInterval(() => void load(), 5000);
    return () => clearInterval(poll);
  }, [load]);

  const printAgain = useCallback(
    async (what: PrintRequestInput) => {
      await api.post(`/businesses/${businessId}/print-requests`, what);
      await load();
    },
    [businessId, load],
  );
  const dismiss = useCallback(
    async (eventId: string) => {
      await api.post(`/businesses/${businessId}/print-problems/${eventId}/dismiss`);
      await load();
    },
    [businessId, load],
  );
  return { ...state, printAgain, dismiss };
}
