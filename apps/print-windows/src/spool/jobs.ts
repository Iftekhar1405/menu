import { randomBytes } from "node:crypto";
import type { Submission } from "@menu/print-agent";
import { createWatcher, type JobState, type Seen, type Watcher } from "./watcher";
import {
  NoPrinterError,
  PrintError,
  deleteJob,
  getJob,
  listPrinters,
  localPrinters,
  sendRaw,
  withPrinter,
  type Handle,
} from "./winspool";

const LOOK_MS = 100;
/** How long a deleted job may take to leave the queue. */
const LEAVE_MS = 3_000;
/** Finished jobs remembered, for an answer that got lost on its way. */
const REMEMBER = 100;

interface Ref {
  printer: string;
  id: number;
  title: string;
  submitted: string;
}

const now = () => performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Windows numbers its jobs from the start again now and then, so a number
 * alone could be somebody's letter. Ours has the same title and time too.
 */
function find(h: Handle, ref: Ref): number | null | "not ours" {
  const job = getJob(h, ref.id);
  if (!job) return null;
  return job.title === ref.title && job.submitted === ref.submitted ? job.status : "not ours";
}

function see(ref: Ref): Seen {
  try {
    return withPrinter(ref.printer, (h) => find(h, ref));
  } catch (err) {
    return err instanceof NoPrinterError ? seeRenamed(ref) : "blind";
  }
}

/** A renamed printer keeps its queue, so the ticket is still in one of them. */
function seeRenamed(ref: Ref): Seen {
  try {
    for (const name of localPrinters()) {
      try {
        const seen = withPrinter(name, (h) => find(h, ref));
        if (typeof seen !== "number") continue;
        ref.printer = name;
        return seen;
      } catch {
        // Not a printer that can be asked. The next may be.
      }
    }
    return "no printer";
  } catch {
    return "blind";
  }
}

/** Submits tickets, and watches each from that moment until it leaves the queue. */
export function createJobs() {
  const watched = new Map<string, { ref: Ref; watcher: Watcher; state: JobState }>();

  function look(key: string): JobState {
    const w = watched.get(key)!;
    const s = see(w.ref);
    w.state = w.watcher.look(s, now());
    return w.state;
  }

  function watch(key: string, ref: Ref, submittedAt: number | null): JobState {
    for (const [k, w] of watched) {
      if (watched.size < REMEMBER) break;
      if (w.state !== "waiting") watched.delete(k);
    }
    watched.set(key, { ref, watcher: createWatcher(submittedAt), state: "waiting" });
    const again = () => {
      if (look(key) === "waiting") setTimeout(again, LOOK_MS);
    };
    if (look(key) === "waiting") setTimeout(again, LOOK_MS);
    return watched.get(key)!.state;
  }

  const check = (key: string): JobState =>
    watched.has(key) ? look(key) : watch(key, JSON.parse(key) as Ref, null);

  return {
    printers: listPrinters,
    check,

    submit(printer: string, bytes: Uint8Array, title: string): Submission {
      const tagged = `${title} ${randomBytes(3).toString("hex")}`;
      try {
        const sent = sendRaw(printer, bytes, tagged);
        const ref: Ref = { printer, title: tagged, ...sent };
        const key = JSON.stringify(ref);
        watch(key, ref, now());
        return { state: "queued", ref: key };
      } catch (err) {
        const none = err instanceof PrintError && err.none;
        return { state: none ? "refused" : "uncertain", error: (err as Error).message };
      }
    },

    /** True once it is out of the queue for good, and did not leave by being printed. */
    async cancel(key: string): Promise<boolean> {
      if (check(key) === "waiting") {
        // The watched one: it knows what the printer is called by now.
        const { ref } = watched.get(key)!;
        try {
          withPrinter(ref.printer, (h) => {
            if (typeof find(h, ref) === "number") deleteJob(h, ref.id);
          });
        } catch (err) {
          // Without its printer it ends by itself, in the wait below.
          if (!(err instanceof NoPrinterError)) throw err;
        }
        const end = now() + LEAVE_MS;
        while (check(key) === "waiting" && now() < end) await sleep(LOOK_MS);
      }
      const state = check(key);
      return state === "removed" || state === "unknown";
    },
  };
}
