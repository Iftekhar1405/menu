import type { AgentStatus, TicketUpdate } from "@menu/print-agent";
import type { JobRow, PrinterInput } from "@menu/shared";

/** All that the window and the tray show. */
export interface AppView {
  screen: "pair" | "setup" | "running";
  stationName: string | null;
  status: AgentStatus;
  detail: string | null;
  /** The record of printed tickets was lost, so some may repeat. */
  journalDamaged: boolean;
  printer: PrinterInput | null;
  /** Newest first. */
  recent: TicketUpdate[];
  missed: JobRow[];
  failed: JobRow[];
  updateNeeded: boolean;
  version: string;
}

export type Alert =
  | { kind: "ticket-failed"; ticket: TicketUpdate }
  | { kind: "printer-stopped"; detail: string };

const RECENT = 50;

/** One line a ticket, the latest word on it, newest ticket first. */
export function recentFirst(tickets: Iterable<TicketUpdate>): TicketUpdate[] {
  return [...tickets]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || Number(b.eventId) - Number(a.eventId))
    .slice(0, RECENT);
}

/** Whether `version` comes before `min`. Both as in 0.10.2. */
export function isOlder(version: string, min: string): boolean {
  const parts = (v: string) => v.split(/[-+]/)[0]!.split(".").map((n) => Number(n) || 0);
  const a = parts(version);
  const b = parts(min);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}
