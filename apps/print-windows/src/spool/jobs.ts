import { randomBytes } from "node:crypto";
import type { Submission } from "@menu/print-agent";
import { createWatcher, type JobState, type Watcher } from "./watcher";
import { PrintError, deleteJob, getJob, listPrinters, sendRaw, withPrinter, type Handle } from "./winspool";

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
function find(h: Handle, ref: Ref) {
  const job = getJob(h, ref.id);
  return job && job.title === ref.title && job.submitted === ref.submitted ? job : null;
}

function status(ref: Ref): number | null | "blind" {
  try {
    return withPrinter(ref.printer, (h) => find(h, ref)?.status ?? null);
  } catch {
    return "blind";
  }
}

/** Submits tickets, and watches each from that moment until it leaves the queue. */
export function createJobs() {
  const watched = new Map<string, { ref: Ref; watcher: Watcher; state: JobState }>();

  function look(key: string): JobState {
    const w = watched.get(key)!;
    const s = status(w.ref);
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
      const ref = JSON.parse(key) as Ref;
      if (check(key) === "waiting") {
        withPrinter(ref.printer, (h) => {
          if (find(h, ref)) deleteJob(h, ref.id);
        });
        const end = now() + LEAVE_MS;
        while (check(key) === "waiting" && now() < end) await sleep(LOOK_MS);
      }
      const state = check(key);
      return state === "removed" || state === "unknown";
    },
  };
}
