/** What a Windows print job's status bits mean here. */
const DELETING = 0x4;
const PRINTED = 0x80;
/** Longer than this between looks, and a job could have been deleted unseen. */
const BLIND_MS = 500;

export type JobState = "waiting" | "done" | "removed" | "unknown";

export interface Watcher {
  /**
   * One look at the queue: the job's status, null when it is not there, or
   * "blind" when Windows would not say. `at` only ever goes up.
   */
  look(status: number | null | "blind", at: number): JobState;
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
  let state: JobState = "waiting";
  return {
    look(status, at) {
      if (state !== "waiting" || status === "blind") return state;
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
