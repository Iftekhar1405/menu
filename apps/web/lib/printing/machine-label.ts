/** A PC in the shop with the print app on it, as the settings page is sent it. */
export interface PrinterPc {
  id: string;
  name: string;
  platform: string;
  appVersion: string | null;
  /** Downloaded, and waiting for a quiet moment. */
  pendingVersion: string | null;
  lastSeenAt: string | null;
  printerState: string | null;
  printerError: string | null;
  /** Where bills come out, in a shop with several PCs. */
  printsBills: boolean;
  outputs: { job: string; deviceLabel: string; paperWidth: number }[];
}

/** The app asks for work every thirty seconds at the slowest. */
const OFFLINE_MS = 2 * 60_000;

/** How it is doing, worst news first. */
export function machineLabel(
  m: PrinterPc,
  now: Date,
): { tone: "ok" | "warn" | "bad"; text: string } {
  if (m.outputs.length === 0) return { tone: "warn", text: "Finish setting up on the PC" };
  if (!m.lastSeenAt) return { tone: "bad", text: "Offline" };

  const quiet = now.getTime() - new Date(m.lastSeenAt).getTime();
  if (quiet > OFFLINE_MS) return { tone: "bad", text: `Offline · last seen ${ago(quiet)}` };

  if (m.printerState === "not-responding") {
    const why = m.printerError && !/not responding/i.test(m.printerError) ? `: ${m.printerError}` : "";
    return { tone: "bad", text: `Printer not responding${why}` };
  }
  return { tone: "ok", text: m.pendingVersion ? "Online · update pending" : "Online" };
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** In two halves, because it is read off one screen and typed into another. */
export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** "9:58", or null once it is over. */
export function timeLeft(expiresAt: string, now: Date): string | null {
  const s = Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 1000);
  return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : null;
}
