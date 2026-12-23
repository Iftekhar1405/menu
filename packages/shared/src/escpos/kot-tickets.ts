import type { KotContents, KotLine } from "../kot";
import { EscPos, toCp437 } from "./bytes";
import { centre, columnsFor, rule, twoCol, wrap, type PaperWidth } from "./layout";
import { formatTicketClock } from "./tickets";

/** Whether an earlier copy of this ticket did, or may have, come out. */
export type KotLabel = "none" | "reprint" | "duplicate";

export type KotPaper =
  /** `contents.items` is what is still to be cooked; `cancelled` is the rest. */
  | { kind: "kot"; contents: KotContents; label: KotLabel; cancelled: KotLine[] }
  | { kind: "void"; contents: KotContents; label: KotLabel }
  | { kind: "test"; businessName: string; stationName: string };

const LABEL: Record<Exclude<KotLabel, "none">, string> = {
  reprint: "*** REPRINT ***",
  duplicate: "*** MAY BE A DUPLICATE - CHECK ***",
};
const CANCELLED = "*** CANCELLED ***";

export function encodeKotPaper(p: KotPaper, width: PaperWidth): Uint8Array {
  const t = new KotWriter(columnsFor(width));
  switch (p.kind) {
    case "kot":
      return t.kot(p.contents, p.label, p.cancelled);
    case "void":
      return t.voidSlip(p.contents, p.label);
    case "test":
      return t.test(p.businessName, p.stationName, width);
  }
}

class KotWriter {
  private readonly p = new EscPos().init();
  constructor(private readonly cols: number) {}

  /** Folded before it is measured: "…" becomes three characters. */
  private wrapped(text: string, indent = 0): void {
    for (const l of wrap(toCp437(text), this.cols, indent)) this.p.line(l);
  }

  private centred(text: string): void {
    for (const l of wrap(toCp437(text), this.cols)) this.p.line(centre(l, this.cols));
  }

  private header(c: KotContents): void {
    this.p.line(rule(this.cols));
    const token = `TOKEN ${c.token}`;
    const table = `TABLE ${toCp437(c.tableLabel)}`;
    if (token.length + 1 + table.length <= this.cols) {
      this.p.line(twoCol(token, table, this.cols));
    } else {
      this.p.line(token);
      this.wrapped(table);
    }
    if (c.seq > 1) this.centred(`*** ROUND ${c.seq} - NEW ITEMS ***`);
    if (c.isRunning) this.centred("** RUNNING TABLE **");
    this.p.line(twoCol(formatTicketClock(c.at), `KOT #${c.kotNumber}`, this.cols));
    this.p.line(rule(this.cols));
  }

  private label(l: KotLabel): void {
    if (l !== "none") this.centred(LABEL[l]);
  }

  private items(items: KotLine[]): void {
    this.p.doubleHeight(true);
    for (const i of items) {
      this.wrapped(`${i.quantity} x ${i.name}`, 4);
      if (i.variant) {
        for (const l of wrap(`(${toCp437(i.variant)})`, this.cols - 4)) this.p.line(`    ${l}`);
      }
    }
    this.p.doubleHeight(false);
  }

  private total(items: KotLine[]): void {
    this.p.line();
    this.p.line(rule(this.cols, "-"));
    this.p.line(twoCol("Items", String(items.reduce((s, i) => s + i.quantity, 0)), this.cols));
  }

  kot(c: KotContents, label: KotLabel, cancelled: KotLine[]): Uint8Array {
    this.header(c);
    this.label(label);
    this.p.line();
    this.items(c.items);
    if (c.note) this.wrapped(`>> ${c.note}`, 3);
    if (cancelled.length > 0) {
      this.p.line();
      this.centred(CANCELLED);
      this.items(cancelled);
    }
    this.total(c.items);
    return this.p.cut().bytes();
  }

  voidSlip(c: KotContents, label: KotLabel): Uint8Array {
    this.p.line(rule(this.cols));
    this.p.doubleHeight(true);
    this.centred(CANCELLED);
    this.p.doubleHeight(false);
    this.header(c);
    this.label(label);
    this.p.line();
    this.items(c.items);
    this.total(c.items);
    return this.p.cut().bytes();
  }

  test(businessName: string, stationName: string, width: PaperWidth): Uint8Array {
    this.centred("TEST PRINT");
    this.centred(businessName);
    this.centred(stationName);
    this.centred(`${width}mm paper`);
    // Every digit on one line, or the width is set wrong.
    this.p.line("1234567890".repeat(5).slice(0, this.cols));
    return this.p.cut().bytes();
  }
}
