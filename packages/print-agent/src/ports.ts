import type { ClaimResponse, JobRow, JobsResponse, PrinterState, ResultBody } from "@menu/shared";

/** What the core needs from whatever it runs on. */

export type Submission =
  /** The printer took all of it. */
  | { state: "done" }
  /** The system's print queue has it. `ref` finds it again, after a restart too. */
  | { state: "queued"; ref: string }
  /** None of it can have come out. */
  | { state: "refused"; error: string }
  /** Some of it may have. */
  | { state: "uncertain"; error: string };

export interface PrinterPort {
  submit(bytes: Uint8Array, title: string): Promise<Submission>;
  /**
   * What became of a queued ticket. Asked about once a second, but not
   * reliably so: a finished job and a deleted one both just vanish from a
   * system queue, so the port must watch the queue itself from the moment it
   * submits, and answer "done" only for a job it saw finish. One that went while
   * nobody was looking is "unknown".
   */
  check(ref: string): Promise<"waiting" | "done" | "removed" | "unknown">;
  /** True only when it is certain the ticket will not come out later. */
  cancel(ref: string): Promise<boolean>;
  /**
   * True when it waits for a printer that tickets no longer go to, and so
   * holds up nobody. Without this, every queued ticket holds up the rest.
   */
  leftBehind?(ref: string): boolean;
}

export interface StoragePort {
  read(): Promise<string | null>;
  /** All or nothing, and on disk before it resolves. */
  write(text: string): Promise<void>;
}

/** The server answered, and the answer was no. Anything else thrown means it was not reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ApiPort {
  jobs(state: PrinterState): Promise<JobsResponse>;
  claim(eventId: string): Promise<ClaimResponse>;
  report(receiptId: string, result: ResultBody): Promise<void>;
  printAgain(eventId: string): Promise<void>;
}

export interface ClockPort {
  /** What the PC's clock says. Only for writing down: it can be set back. */
  now(): number;
  /** Milliseconds that only ever go up. For every wait. */
  monotonic(): number;
  sleep(ms: number): { done: Promise<void>; cancel(): void };
}

export interface RealtimePort {
  /** Returns how to disconnect. */
  connect(
    to: NonNullable<JobsResponse["realtime"]>,
    onPing: () => void,
    onState: (up: boolean) => void,
  ): () => void;
}

export type AgentStatus = "working" | "offline" | "printer-problem" | "unpaired";

export type TicketUpdate = JobRow & {
  status: "printing" | "queued" | "printed" | "failed" | "uncertain" | "cancelled";
};

export interface AgentPorts {
  printer: PrinterPort;
  storage: StoragePort;
  api: ApiPort;
  clock: ClockPort;
  realtime: RealtimePort;
}

/** Told what happens, for showing. What these throw is ignored: a broken screen must not cost a ticket. */
export interface AgentEvents {
  status(s: AgentStatus, detail?: string): void;
  /** `past` for one that ended before this start, repeated only to be shown. */
  ticket(t: TicketUpdate, past?: boolean): void;
  /** The record of printed tickets could not be read, so some may repeat. */
  notice?(kind: "journal-damaged"): void;
  /** What the server last said, for showing missed and failed tickets. */
  jobs?(j: JobsResponse): void;
}

export interface Agent {
  start(): Promise<void>;
  /** Resolves once nothing is half done. */
  stop(): Promise<void>;
  /** Look for work now. */
  wake(): void;
  printAgain(eventId: string): Promise<void>;
}
