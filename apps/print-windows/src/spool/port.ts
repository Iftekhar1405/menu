import type { PrinterPort, Submission } from "@menu/print-agent";
import type { JobState } from "./watcher";

export interface PrinterInfo {
  name: string;
  isDefault: boolean;
}

/** Windows' print system, reached through another process. */
export interface Spool {
  printers(): Promise<PrinterInfo[]>;
  submit(printer: string, bytes: Uint8Array, title: string): Promise<Submission>;
  /** Rejects when Windows does not answer: that says nothing about the ticket. */
  check(ref: string): Promise<JobState>;
  cancel(ref: string): Promise<boolean>;
  close(): void;
}

/** The part of a child process this needs, so that Electron's and Node's both do. */
export interface ChildLike {
  send(message: unknown): void;
  listen(message: (m: unknown) => void, exit: () => void): void;
  kill(): void;
}

const ANSWER_MS = 15_000;

/**
 * A printer driver can hang for good inside a call, and take its whole process
 * along. So the calls are made in a process that can be thrown away: no answer
 * in time and it is killed, and the next question starts another.
 */
export function startSpool(fork: () => ChildLike): Spool {
  interface Waiting {
    resolve(value: never): void;
    reject(err: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }
  let current: { child: ChildLike; waiting: Map<number, Waiting> } | null = null;
  let closed = false;
  let last = 0;

  function drop(which: NonNullable<typeof current>, why: string) {
    if (current === which) current = null;
    for (const w of which.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(why));
    }
    which.waiting.clear();
  }

  function start() {
    const mine = { child: fork(), waiting: new Map<number, Waiting>() };
    mine.child.listen(
      (m) => {
        const { n, value, error } = m as { n: number; value?: unknown; error?: string };
        const w = mine.waiting.get(n);
        if (!w) return;
        mine.waiting.delete(n);
        clearTimeout(w.timer);
        if (error === undefined) w.resolve(value as never);
        else w.reject(new Error(error));
      },
      () => drop(mine, "Windows printing stopped unexpectedly"),
    );
    return mine;
  }

  function ask<T>(op: string, ...args: unknown[]): Promise<T> {
    if (closed) return Promise.reject(new Error("Printing is closed"));
    const to = (current ??= start());
    const n = ++last;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        drop(to, "Windows printing did not answer");
        to.child.kill();
      }, ANSWER_MS);
      to.waiting.set(n, { resolve, reject, timer });
      to.child.send({ n, op, args });
    });
  }

  return {
    printers: () => ask("printers"),
    submit: (printer, bytes, title) =>
      ask<Submission>("submit", printer, bytes, title).catch((err: Error) => ({
        state: "uncertain",
        error: err.message,
      })),
    check: (ref) => ask("check", ref),
    cancel: (ref) => ask<boolean>("cancel", ref).catch(() => false),
    close() {
      closed = true;
      const was = current;
      if (!was) return;
      drop(was, "Printing is closed");
      was.child.kill();
    },
  };
}

/** Which printer a ticket was handed to, from what `submit` gave for it. */
export const printerOf = (ref: string) => (JSON.parse(ref) as { printer: string }).printer;

export function windowsPrinter(name: string, spool: Spool): PrinterPort {
  return {
    submit: (bytes, title) => spool.submit(name, bytes, title),
    check: (ref) => spool.check(ref),
    cancel: (ref) => spool.cancel(ref),
  };
}
