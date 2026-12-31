"use client";

import { useState } from "react";
import { placeName } from "@menu/shared";
import type { PrintProblem, PrintRequestInput } from "@menu/shared";
import { ApiError } from "@/lib/api-client";
import { useConfirm } from "@/components/confirm";
import { Button } from "@/components/ui";
import { problemReason, problemText } from "@/lib/printing/problems";

/**
 * Every ticket the kitchen may not have, above the board rather than on it:
 * a cancelled or closed order has no card, and its cancellation slip is the
 * one that matters most, because somebody may still be cooking.
 */
export function ProblemsStrip({
  problems,
  onPrintAgain,
  onDismiss,
}: {
  problems: PrintProblem[];
  onPrintAgain: (what: PrintRequestInput) => Promise<void>;
  onDismiss: (eventId: string) => Promise<void>;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (problems.length === 0) return null;

  async function act(p: PrintProblem, what: () => Promise<void>) {
    setBusy(p.eventId);
    setError(null);
    try {
      await what();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function dismiss(p: PrintProblem) {
    if (p.type === "void") {
      const ok = await confirm({
        title: "Has the kitchen been told to stop cooking it?",
        body: `The cancellation for KOT ${p.kotNumber}, ${placeName(p.tableLabel)}, did not print.`,
        confirmLabel: "Yes, dismiss",
        cancelLabel: "Not yet",
      });
      if (!ok) return;
    }
    await act(p, () => onDismiss(p.eventId));
  }

  return (
    <section
      aria-label="Printing problems"
      className="mb-6 rounded-2xl border border-[#F0D5D3] bg-[#FDF3F2] p-4 dark:border-[rgba(179,38,30,0.35)] dark:bg-[rgba(179,38,30,0.1)]"
    >
      <h2 className="text-[13px] font-semibold text-[#8C1D18] dark:text-[#F2B8B5]">
        {problems.length === 1 ? "1 ticket did not print" : `${problems.length} tickets did not print`}
      </h2>
      {error && (
        <p role="alert" className="mt-1 text-[13px] text-[#8C1D18] dark:text-[#F2B8B5]">
          {error}
        </p>
      )}
      <ul className="mt-2 max-h-[40vh] space-y-2 overflow-y-auto">
        {problems.map((p) => (
          <li key={p.eventId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
            <div className="min-w-0">
              <p className="text-[14px] text-ink">{problemText(p)}</p>
              {problemReason(p) && <p className="text-[12.5px] text-muted">{problemReason(p)}</p>}
            </div>
            <div className="flex gap-1.5">
              <Button
                size="sm"
                loading={busy === p.eventId}
                onClick={() => void act(p, () => onPrintAgain({ eventId: p.eventId }))}
              >
                Print again
              </Button>
              <Button size="sm" variant="ghost" disabled={busy === p.eventId} onClick={() => void dismiss(p)}>
                Dismiss
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
