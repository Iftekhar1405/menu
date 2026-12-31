import type { TableStatus } from "@/lib/table-status";

/**
 * Fill, border and dot per status. Colour is never the only signal: every
 * card also says its status in words.
 */
export const STATUS_LOOK: Record<TableStatus, { label: string; card: string; dot: string }> = {
  free: {
    label: "Free",
    card: "bg-surface border-line text-ink",
    dot: "bg-[#94a3b8]",
  },
  new: {
    label: "New order",
    card: "bg-[#ffedd5] border-[#f97316] text-[#7c2d12] dark:bg-[rgba(249,115,22,0.2)] dark:border-[#f97316] dark:text-[#fdba74]",
    dot: "bg-[#f97316]",
  },
  kitchen: {
    label: "In the kitchen",
    card: "bg-[#dbeafe] border-[#3b82f6] text-[#1e40af] dark:bg-[rgba(59,130,246,0.18)] dark:border-[#3b82f6] dark:text-[#93c5fd]",
    dot: "bg-[#3b82f6]",
  },
  ready: {
    label: "Ready",
    card: "bg-[#d1fae5] border-[#10b981] text-[#065f46] dark:bg-[rgba(16,185,129,0.18)] dark:border-[#10b981] dark:text-[#6ee7b7]",
    dot: "bg-[#10b981]",
  },
  served: {
    label: "Served, not paid",
    card: "bg-[#ede9fe] border-[#8b5cf6] text-[#5b21b6] dark:bg-[rgba(139,92,246,0.2)] dark:border-[#8b5cf6] dark:text-[#c4b5fd]",
    dot: "bg-[#8b5cf6]",
  },
  paused: {
    label: "Paused",
    card: "bg-raised border-dashed border-line text-muted",
    dot: "bg-[#64748b]",
  },
};
