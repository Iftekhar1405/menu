import type { KotContents, KotLine } from "../kot";
import { EscPos, toCp437 } from "./bytes";
import { centre, columnsFor, rule, twoCol, wrap, type PaperWidth } from "./layout";
import { needsRaster, rasterBytes, withoutDecoration, type RasterLine } from "./raster";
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
/** Never a blank: a cook can look up a name, not a gap. */
const UNPRINTABLE = "[name not printable - see board]";

/** Without `raster`, text the printer cannot show is called unprintable. */
export function encodeKotPaper(
  p: KotPaper,
  width: PaperWidth,
  raster: RasterLine = () => null,
): Uint8Array {
  const t = new KotWriter(columnsFor(width), raster);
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
  private tall = false;

  constructor(
    private readonly cols: number,
    private readonly raster: RasterLine,
  ) {}

  /**
   * One piece of text that may contain anything a person typed.
   *
   * `before` and `after` are ours and always printable, so they survive when
   * `text` does not: "3 x [name not printable - see board]".
   */
  private typed(
    before: string,
    text: string,
    after = "",
    o: { margin?: number; hang?: number; align?: "left" | "center" } = {},
  ): void {
    const { margin = 0, hang = 0, align = "left" } = o;
    const clean = withoutDecoration(text);

    if (needsRaster(clean)) {
      const drawn = this.raster(before + clean + after, {
        dots: this.cols === 48 ? 576 : 384,
        tall: this.tall,
        align,
        // A text column is 12 dots on both rolls.
        indent: margin * 12,
      });
      if (drawn) {
        this.p.raw(rasterBytes(drawn));
        return;
      }
    }

    const shown = needsRaster(clean) ? UNPRINTABLE : toCp437(clean);
    // Folded before it is measured: "…" becomes three characters.
    for (const l of wrap(before + shown + after, this.cols - margin, hang)) {
      this.p.line(align === "center" ? centre(l, this.cols) : " ".repeat(margin) + l);
    }
  }

  private centred(text: string): void {
    this.typed("", text, "", { align: "center" });
  }

  private doubleHeight(on: boolean): void {
    this.tall = on;
    this.p.doubleHeight(on);
  }

  private header(c: KotContents): void {
    this.p.line(rule(this.cols));
    const token = `TOKEN ${c.token}`;
    const table = `TABLE ${toCp437(withoutDecoration(c.tableLabel))}`;
    if (!needsRaster(c.tableLabel) && token.length + 1 + table.length <= this.cols) {
      this.p.line(twoCol(token, table, this.cols));
    } else {
      this.p.line(token);
      this.typed("TABLE ", c.tableLabel);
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
    this.doubleHeight(true);
    for (const i of items) {
      this.typed(`${i.quantity} x `, i.name, "", { hang: 4 });
      if (i.variant) this.typed("(", i.variant, ")", { margin: 4 });
    }
    this.doubleHeight(false);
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
    if (c.note) this.typed(">> ", c.note, "", { hang: 3 });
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
    this.doubleHeight(true);
    this.centred(CANCELLED);
    this.doubleHeight(false);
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
    // Drawn as dots, as a Hindi dish name is. Printers fail at that separately.
    this.centred("पनीर टिक्का");
    // Every digit on one line, or the width is set wrong.
    this.p.line("1234567890".repeat(5).slice(0, this.cols));
    return this.p.cut().bytes();
  }
}
