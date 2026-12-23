import type { JobRow } from "@menu/shared";
import type { StoragePort, TicketUpdate } from "./ports";

/**
 * What this machine has taken and not finished with, written down before
 * each step so that a power cut leaves the truth behind.
 *
 * - claimed:  asked for. Nothing has gone to the printer
 * - sending:  may or may not have reached it
 * - queued:   in the system's print queue, under `ref`
 * - the rest: over, and the server is still to be told
 */
export interface Entry {
  row: JobRow;
  state: "claimed" | "sending" | "queued" | "printed" | "failed" | "uncertain";
  receiptId?: string;
  ref?: string;
  /** When it was queued. */
  since?: number;
  /** The server has been told it is queued. */
  toldQueued?: boolean;
  error?: string;
  retryable?: boolean;
}

/** This PC could not do its part, as opposed to the server not being there. */
export class LocalError extends Error {}

/** How many finished tickets are kept, only to show. */
const KEEP = 50;

export class Journal {
  private entries = new Map<string, Entry>();
  private done: TicketUpdate[] = [];

  constructor(private readonly storage: StoragePort) {}

  /** False when there was something there that could not be read. */
  async load(): Promise<boolean> {
    const text = await this.storage.read();
    if (!text) return true;
    try {
      const saved = JSON.parse(text) as { v: number; entries: Entry[]; done: TicketUpdate[] };
      if (saved.v !== 1) return false;
      this.entries = new Map(saved.entries.map((e) => [e.row.eventId, e]));
      this.done = saved.done;
      return true;
    } catch {
      return false;
    }
  }

  all(): Entry[] {
    return [...this.entries.values()];
  }

  has(eventId: string): boolean {
    return this.entries.has(eventId);
  }

  recent(): TicketUpdate[] {
    return this.done;
  }

  async set(e: Entry): Promise<void> {
    this.entries.set(e.row.eventId, e);
    await this.save();
  }

  /** Over, and nobody is left to tell. */
  async finish(eventId: string, shown?: TicketUpdate): Promise<void> {
    this.entries.delete(eventId);
    if (shown) this.done = [...this.done, shown].slice(-KEEP);
    await this.save();
  }

  async clear(): Promise<void> {
    this.entries.clear();
    this.done = [];
    await this.storage.write("");
  }

  private async save(): Promise<void> {
    try {
      await this.storage.write(JSON.stringify({ v: 1, entries: this.all(), done: this.done }));
    } catch (err) {
      throw new LocalError(err instanceof Error ? err.message : String(err));
    }
  }
}
