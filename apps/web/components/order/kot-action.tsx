"use client";

import type { PrintProblem } from "@menu/shared";
import type { OrderRound } from "@/lib/types";
import { Button } from "@/components/ui";

/** Where a round's KOT stands, and the one thing worth doing about it. */
export function KotAction({
  round,
  problem,
  busy,
  onPrint,
  onReprint,
}: {
  round: OrderRound;
  /** The ticket went out and did not come out. */
  problem: PrintProblem | null;
  busy: boolean;
  /** A KOT of the round as it now stands. */
  onPrint: () => void;
  /** Another copy of the one it had. */
  onReprint: () => void;
}) {
  if (round.status !== "accepted" && round.status !== "preparing" && round.status !== "ready") return null;

  if (round.kotState === "changed" || round.kotState === "skipped") {
    const changed = round.kotState === "changed";
    return (
      <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl bg-[var(--accent-soft)] py-1 pl-3 pr-1">
        <p className="min-w-0 text-[12.5px] text-[var(--accent-strong)]">
          {changed ? "Changed since the KOT printed" : "KOT not printed"}
        </p>
        <Button size="sm" variant="ghost" loading={busy} onClick={onPrint}>
          {changed ? "Print updated KOT" : "Print KOT"}
        </Button>
      </div>
    );
  }
  if (problem) {
    return (
      <p className="mt-1.5 text-[12.5px] font-semibold text-[#8C1D18] dark:text-[#F2B8B5]">
        KOT not printed · {problem.machines.map((m) => m.name).join(", ")}
      </p>
    );
  }
  return (
    <button
      type="button"
      onClick={onReprint}
      className="mt-0.5 min-h-9 text-[12.5px] text-faint underline-offset-2 hover:text-ink hover:underline"
    >
      Print KOT again
    </button>
  );
}
