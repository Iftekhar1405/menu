/** What a Windows print job's status bits mean here. */
const DELETING = 0x4;
const PRINTED = 0x80;
/** Longer than this between looks, and a job could have been deleted unseen. */
const BLIND_MS = 500;

/** Longer than this without its printer, and nothing will be heard of a job again. */
const PRINTER_GONE_MS = 2_000;

/**
 * One look at the queue: the job's status, null when it is not there, "not
 * ours" when its number is now another job's, "no printer" when Windows has no
 * such printer, and "blind" when Windows would not say.
 */
export type Seen = number | null | "not ours" | "no printer" | "blind";

export type JobState = "waiting" | "done" | "removed" | "unknown";

export interface Watcher {
  /** `at` only ever goes up. */
  look(seen: Seen, at: number): JobState;
}

/**
 * Tells a job that finished from one that was deleted. Windows removes both
 * from its queue without a word, but a deleted one says so for about half a
 * second first. So: seen being deleted and then gone was removed, gone while
 * being watched was printed, and gone while nobody looked is anyone's guess.
 *
 * `submittedAt` is null for a job found after a restart.
 */
export function createWatcher(submittedAt: number | null): Watcher {
  let seenAt = submittedAt;
  let deleting = false;
  let printerGoneAt: number | null = null;
  let state: JobState = "waiting";
  return {
    look(status, at) {
      if (state !== "waiting" || status === "blind") return state;
      if (status === "no printer") {
        // Not at the first look: a printer being renamed is away for a moment.
        printerGoneAt ??= at;
        if (at - printerGoneAt >= PRINTER_GONE_MS) state = "unknown";
        return state;
      }
      printerGoneAt = null;
      if (status === "not ours") {
        state = deleting ? "removed" : "unknown";
        return state;
      }
      if (status === null) {
        if (deleting) state = "removed";
        else state = seenAt !== null && at - seenAt <= BLIND_MS ? "done" : "unknown";
        return state;
      }
      seenAt = at;
      // Said by printers set to keep printed documents, whose jobs never leave.
      if (status & PRINTED) state = "done";
      else if (status & DELETING) deleting = true;
      return state;
    },
  };
}
