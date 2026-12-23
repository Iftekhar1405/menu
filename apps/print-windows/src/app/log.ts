import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * What happened, for whoever has to find out why a ticket did not print:
 * numbers and states. Never the token, nor anything a diner wrote.
 */
export function createLog(dir: string, { bytes = 1_000_000, files = 5 } = {}) {
  const name = (n: number) => join(dir, n ? `app.${n}.log` : "app.log");
  return (line: string) => {
    try {
      mkdirSync(dir, { recursive: true });
      const size = statSync(name(0), { throwIfNoEntry: false })?.size ?? 0;
      if (size >= bytes) {
        for (let n = files - 2; n >= 0; n--) {
          if (statSync(name(n), { throwIfNoEntry: false })) renameSync(name(n), name(n + 1));
        }
      }
      appendFileSync(name(0), `${new Date().toISOString()} ${line}\n`);
    } catch {
      // A full disk must not cost a ticket.
    }
  };
}
