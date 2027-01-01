import type { KotContents, KotLine } from "../kot";
import { placeName } from "../parcel";
import { sumQuantity } from "../quantity";
import { EscPos, toCp437 } from "./bytes";
import { centre, columnsFor, rule, twoCol, wrap, type PaperWidth } from "./layout";
import { needsRaster, rasterBytes, withoutDecoration, withoutSymbols, type RasterLine } from "./raster";
import { formatTicketClock, formatTicketTime, type BillLineTicket, type BillTicket } from "./tickets";

/** Whether an earlier copy of this ticket did, or may have, come out. */
export type KotLabel = "none" | "reprint" | "duplicate";

export type KotPaper =
  /** `contents.items` is what is still to be cooked; `cancelled` is the rest. */
  | { kind: "kot"; contents: KotContents; label: KotLabel; cancelled: KotLine[] }
  | { kind: "void"; contents: KotContents; label: KotLabel }
  | { kind: "bill"; bill: BillTicket; label: KotLabel }
  | { kind: "test"; businessName: string; stationName: string };

const LABEL: Record<Exclude<KotLabel, "none">, string> = {
  reprint: "*** REPRINT ***",
  duplicate: "*** MAY BE A DUPLICATE - CHECK ***",
};
const CANCELLED = "*** CANCELLED ***";
/** Never a blank: a cook can look up a name, not a gap. */
const UNPRINTABLE = "[name not printable - see board]";

/**
 * The letters of a name the printer has, and a warning if any are missing.
 * What is left of a name without a single letter is no name: "2" of "தோசை 2"
 * would only mislead.
 */
export function printable(clean: string, typed: string): string {
  const plain = withoutSymbols(clean);
  const shown = toCp437(plain).trim();
  if (!needsRaster(plain) && (shown !== "" || typed.trim() === "")) return shown;
  return /\p{L}/u.test(shown) ? `${shown} ${UNPRINTABLE}` : UNPRINTABLE;
}

/**
 * Without `raster`, text the printer cannot show is called unprintable.
 *
 * `now` puts the day on a ticket that did not fire today: a time alone would
 * pass yesterday's 8:42 pm for tonight's.
 */
export function encodeKotPaper(
  p: KotPaper & { now?: string },
  width: PaperWidth,
  raster: RasterLine = () => null,
): Uint8Array {
  const t = new KotWriter(columnsFor(width), raster, p.now);
  switch (p.kind) {
    case "kot":
      return t.kot(p.contents, p.label, p.cancelled);
    case "void":
      return t.voidSlip(p.contents, p.label);
    case "bill":
      return t.bill(p.bill, p.label);
    case "test":
      return t.test(p.businessName, p.stationName, width);
  }
}

/** "23 Dec", in the shop's own day. */
export const dayOf = (iso: string) => formatTicketTime(iso).split(",")[0];

class KotWriter {
  private readonly p = new EscPos().init();
  private tall = false;

  constructor(
    private readonly cols: number,
    private readonly raster: RasterLine,
    private readonly now?: string,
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

    // As it was typed if the font has it all, else without its symbols.
    for (const t of needsRaster(clean) ? new Set([clean, withoutSymbols(clean)]) : []) {
      const drawn = needsRaster(t)
        ? this.raster(before + t + after, {
            dots: this.cols === 48 ? 576 : 384,
            tall: this.tall,
            align,
            // A text column is 12 dots on both rolls.
            indent: margin * 12,
          })
        : null;
      if (drawn) {
        this.p.raw(rasterBytes(drawn));
        return;
      }
    }

    const shown = printable(clean, text);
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
    if (placeName(c.tableLabel) === c.tableLabel) {
      // Large, because it is packed and not plated.
      this.doubleHeight(true);
      this.typed("", c.tableLabel.toUpperCase());
      this.p.line(token);
      if (c.customer) this.typed("", c.customer);
      this.doubleHeight(false);
      this.headerFoot(c);
      return;
    }
    const table = `TABLE ${toCp437(withoutDecoration(c.tableLabel))}`;
    const plain = !needsRaster(c.tableLabel) && withoutDecoration(c.tableLabel) !== "";
    if (plain && token.length + 1 + table.length <= this.cols) {
      this.p.line(twoCol(token, table, this.cols));
    } else {
      this.p.line(token);
      this.typed("TABLE ", c.tableLabel);
    }
    this.headerFoot(c);
  }

  private headerFoot(c: KotContents): void {
    if (c.seq > 1) this.centred(`*** ROUND ${c.seq} - NEW ITEMS ***`);
    if (c.isRunning) this.centred("** RUNNING TABLE **");
    const today = !this.now || dayOf(this.now) === dayOf(c.at);
    this.p.line(twoCol(today ? formatTicketClock(c.at) : formatTicketTime(c.at), `KOT #${c.kotNumber}`, this.cols));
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
      if (i.note) this.typed(">> ", i.note, "", { hang: 3, margin: 4 });
    }
    this.doubleHeight(false);
  }

  private total(items: KotLine[]): void {
    this.p.line();
    this.p.line(rule(this.cols, "-"));
    this.p.line(twoCol("Items", String(sumQuantity(items)), this.cols));
  }

  kot(c: KotContents, label: KotLabel, cancelled: KotLine[]): Uint8Array {
    this.header(c);
    if (c.updated) {
      this.centred("*** UPDATED KOT ***");
      this.centred("Use this instead of the earlier one");
    }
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

  /**
   * The approved bill (billSlip in tickets.ts), and names it could not print:
   * Hindi is drawn, and one too long for its line wraps instead of being cut.
   */
  bill(b: BillTicket, label: KotLabel): Uint8Array {
    const { p, cols } = this;
    this.centred(b.businessName);
    for (const a of b.addressLines) this.centred(a);
    if (b.gstin) this.centred(`GSTIN ${b.gstin}`);
    this.label(label);
    p.line();

    const number = `Bill #${b.billNumber}`;
    const place = placeName(b.tableLabel);
    if (this.fits(b.tableLabel, cols - number.length - 7)) {
      p.line(twoCol(number, toCp437(withoutDecoration(place)), cols));
    } else {
      p.line(number);
      this.typed("", place);
    }
    p.line(twoCol(`Token ${b.token}`, formatTicketTime(b.issuedAt), cols));
    p.line(rule(cols));
    for (const l of b.lines) this.billLine(l);

    p.line(rule(cols, "-"));
    p.line(twoCol("Subtotal", b.subtotal, cols));
    if (b.taxLine) p.line(twoCol(b.taxLine, b.taxTotal, cols));
    const hasService = Number(b.serviceCharge) > 0;
    if (hasService) p.line(twoCol(`Service charge ${b.serviceChargeRate}%`, b.serviceCharge, cols));
    if (Number(b.roundOff) !== 0) p.line(twoCol("Round off", b.roundOff, cols));

    p.line(rule(cols));
    p.bold(true).line(twoCol("TOTAL", b.total, cols)).bold(false);
    p.line(rule(cols));
    p.line();
    this.centred("This is a receipt, not a GST tax invoice.");
    if (hasService) {
      p.line();
      this.centred("Service charge is voluntary. Ask us to remove it.");
    }
    if (b.receiptFooter) {
      p.line();
      this.centred(b.receiptFooter);
    }
    return p.cut().bytes();
  }

  /** The amount goes beside the name if it fits there, else under it. */
  private billLine(l: BillLineTicket): void {
    const { p, cols } = this;
    const each = `   ${l.quantity} x ${l.unitPrice}`;
    const beside = this.fits(l.name, cols - l.lineTotal.length - 1);
    if (beside) p.line(twoCol(toCp437(withoutDecoration(l.name)), l.lineTotal, cols));
    else this.typed("", l.name);

    const first = beside ? each : twoCol(each, l.lineTotal, cols);
    if (!l.variant) p.line(first);
    else if (beside && this.fits(l.variant, cols - each.length - 3)) {
      p.line(`${each} - ${toCp437(withoutDecoration(l.variant))}`);
    } else {
      p.line(first);
      this.typed("", l.variant, "", { margin: 3 });
    }
  }

  /** Whether the printer has every letter of it, and room for them on one line. */
  private fits(text: string, room: number): boolean {
    const clean = withoutDecoration(text);
    return clean !== "" && !needsRaster(clean) && toCp437(clean).length <= room;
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
