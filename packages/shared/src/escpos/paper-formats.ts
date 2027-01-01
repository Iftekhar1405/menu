import { BILL_FORMATS, KOT_FORMATS, type BillFormat, type KotFormat } from "../enums";
import type { KotContents, KotLine } from "../kot";
import { placeName } from "../parcel";
import { sumQuantity } from "../quantity";
import { PAYMENT_MODE_LABEL } from "../sales";
import { EscPos } from "./bytes";
import { dayOf, encodeKotPaper, type KotLabel, type KotPaper } from "./kot-tickets";
import type { PaperWidth } from "./layout";
import { rasterBytes, type Raster, type RasterLine } from "./raster";
import {
  formatTicketClock,
  formatTicketStamp,
  formatTicketTime,
  type BillLineTicket,
  type BillTicket,
} from "./tickets";

/**
 * The layouts a shop can choose between.
 *
 * "classic" is the printer's own letters (kot-tickets.ts). The others are
 * described here as rows, which the API draws for the printer and the
 * settings page draws on screen, so a preview cannot drift from the paper.
 *
 * What a slip must say is decided once, in the helpers, and never by a
 * format: a new layout cannot lose the service charge notice or a
 * cancellation.
 */

export type PaperSize = "s" | "m" | "l" | "xl";

export interface PaperCell {
  text: string;
  /** Width in printer dots. Cells without one share what is left. */
  dots?: number;
  align?: "left" | "center" | "right";
  bold?: boolean;
  /** A figure: made smaller if it must be, never broken over two lines. */
  oneLine?: boolean;
}

export type PaperRow =
  | { kind: "text"; size: PaperSize; cells: PaperCell[]; /** White on black. */ inverse?: boolean }
  | { kind: "rule"; dashed?: boolean }
  | { kind: "gap" };

/** Everything both renderers measure with, in printer dots. */
export const PAPER: Record<
  PaperWidth,
  { dots: number; margin: number; gap: number; size: Record<PaperSize, number> }
> = {
  58: { dots: 384, margin: 8, gap: 10, size: { s: 19, m: 22, l: 28, xl: 46 } },
  80: { dots: 576, margin: 16, gap: 12, size: { s: 22, m: 26, l: 34, xl: 56 } },
};
/** Of the letter size. Devanagari needs the room above and below. */
export const PAPER_LINE_HEIGHT = 1.4;

export type DrawRows = (rows: PaperRow[], width: PaperWidth) => Raster;

export interface PrintedOn {
  width: PaperWidth;
  businessName: string;
  /** As stored. One this version does not know prints as classic. */
  billFormat: string;
  kotFormat: string;
}

type Paper = KotPaper & { now?: string };

/** Printers with little memory lose the end of one tall image. */
const BAND = 128;

export function encodePaper(p: Paper, on: PrintedOn, draw: { line: RasterLine; rows: DrawRows }): Uint8Array {
  const rows = paperRows(p, on);
  if (!rows) return encodeKotPaper(p, on.width, draw.line);

  const { widthBytes, height, bits } = draw.rows(rows, on.width);
  const out = new EscPos().init();
  for (let y = 0; y < height; y += BAND) {
    const h = Math.min(BAND, height - y);
    out.raw(rasterBytes({ widthBytes, height: h, bits: bits.subarray(y * widthBytes, (y + h) * widthBytes) }));
  }
  return out.cut().bytes();
}

/** The rows of a drawn format, or null for one in the printer's own letters. */
export function paperRows(p: Paper, on: PrintedOn): PaperRow[] | null {
  if (p.kind === "test") return null;
  if (p.kind === "bill") {
    const format = BILL_FORMATS.find((f) => f === on.billFormat) ?? "classic";
    return format === "classic" ? null : BILLS[format](p.bill, p.label, on.width);
  }
  const format = KOT_FORMATS.find((f) => f === on.kotFormat) ?? "classic";
  if (format === "classic") return null;
  const slip: KotSlip = {
    c: p.contents,
    businessName: on.businessName,
    width: on.width,
    at: !p.now || dayOf(p.now) === dayOf(p.contents.at) ? formatTicketClock(p.contents.at) : formatTicketTime(p.contents.at),
  };
  const f = KOTS[format];
  const cancelled = p.kind === "kot" ? p.cancelled : [];
  return [
    ...(p.kind === "void" ? [banner("CANCELLED", "l"), GAP] : []),
    ...f.head(slip),
    ...warnings(p.contents, p.label),
    ...f.items(p.contents.items, slip),
    ...(p.contents.note ? [text(`>> ${p.contents.note}`, "m", { bold: true })] : []),
    ...(cancelled.length > 0 ? [GAP, banner("CANCELLED", "m"), ...f.items(cancelled, slip)] : []),
    ...f.foot(p.contents.items),
  ];
}

// ── Pieces ──────────────────────────────────────────────────────────────────

const RULE: PaperRow = { kind: "rule" };
const DASHES: PaperRow = { kind: "rule", dashed: true };
const GAP: PaperRow = { kind: "gap" };

const text = (t: string, size: PaperSize, o: Omit<PaperCell, "text"> = {}): PaperRow => ({
  kind: "text",
  size,
  cells: [{ text: t, ...o }],
});
const centred = (t: string, size: PaperSize, bold = false) => text(t, size, { align: "center", bold });
const banner = (t: string, size: PaperSize): PaperRow => ({
  kind: "text",
  size,
  inverse: true,
  cells: [{ text: t, align: "center", bold: true }],
});
const pair = (left: string, right: string, size: PaperSize, bold = false): PaperRow => ({
  kind: "text",
  size,
  cells: [{ text: left, bold }, { text: right, align: "right", bold }],
});

/** Room for the widest of some figures: a digit is under 0.6 of its size. */
function column(texts: string[], size: PaperSize, width: PaperWidth): number {
  const longest = Math.max(...texts.map((t) => t.length));
  return Math.ceil((longest * 0.6 + 1) * PAPER[width].size[size]);
}
/** A label on the left, and its amount in full whatever the label's length. */
const amount = (label: string, value: string, size: PaperSize, width: PaperWidth, bold = false): PaperRow => ({
  kind: "text",
  size,
  cells: [
    { text: label, bold },
    { text: value, bold, align: "right", oneLine: true, dots: column([value], size, width) },
  ],
});

/** The total, white on black, as large as the roll has room for. */
function totalBar(value: string, width: PaperWidth): PaperRow {
  const size: PaperSize = width === 58 ? "l" : "xl";
  return {
    kind: "text",
    size,
    inverse: true,
    cells: [
      { text: "TOTAL", bold: true, oneLine: true },
      { text: value, bold: true, align: "right", oneLine: true, dots: column([value], size, width) },
    ],
  };
}

const isParcel = (label: string) => placeName(label) === label.trim();
const serviceType = (label: string) => (isParcel(label) ? "PARCEL" : "DINE IN");
/** "14" of a table somebody named "Table 14", so it is not "Table: Table 14". */
const tableNo = (label: string) => label.trim().replace(/^table\s+(?=\S)/i, "");
const place = (label: string) => (isParcel(label) ? label.trim() : `Table ${tableNo(label)}`);
const withVariant = (i: { name: string; variant: string | null }) => (i.variant ? `${i.name} (${i.variant})` : i.name);

const LABELS: Record<Exclude<KotLabel, "none">, string> = {
  reprint: "REPRINT",
  duplicate: "MAY BE A DUPLICATE - CHECK",
};
const copyLabel = (l: KotLabel): PaperRow[] => (l === "none" ? [] : [banner(LABELS[l], "m")]);

// ── Bills ───────────────────────────────────────────────────────────────────

const hasService = (b: BillTicket) => Number(b.serviceCharge) > 0;

/** What stands between the items and the total. */
function sums(b: BillTicket): [string, string][] {
  return [
    ["Subtotal", b.subtotal],
    ...(b.taxLine ? [[b.taxLine, b.taxTotal] as [string, string]] : []),
    ...(hasService(b) ? [[`Service charge ${b.serviceChargeRate}%`, b.serviceCharge] as [string, string]] : []),
    ...(Number(b.roundOff) !== 0 ? [["Round off", b.roundOff] as [string, string]] : []),
  ];
}

function billFoot(b: BillTicket): PaperRow[] {
  return [
    GAP,
    centred("This is a receipt, not a GST tax invoice.", "s"),
    ...(hasService(b) ? [centred("Service charge is voluntary. Ask us to remove it.", "s")] : []),
    ...(b.receiptFooter
      ? [GAP, ...b.receiptFooter.split(/\r?\n/).filter((l) => l.trim()).map((l) => centred(l, "m"))]
      : []),
  ];
}

function billTable(lines: BillLineTicket[], width: PaperWidth): PaperRow[] {
  // Four columns are a squeeze on the narrow roll.
  const size: PaperSize = width === 58 ? "s" : "m";
  const price = column(["Price", ...lines.map((l) => l.unitPrice)], size, width);
  const qty = column(["Qty", ...lines.map((l) => String(l.quantity))], size, width);
  const total = column(["Amount", ...lines.map((l) => l.lineTotal)], size, width);
  const row = (cells: [string, string, string, string], bold = false): PaperRow => ({
    kind: "text",
    size,
    cells: [
      { text: cells[0], bold },
      { text: cells[1], bold, align: "right", oneLine: true, dots: price },
      { text: cells[2], bold, align: "right", oneLine: true, dots: qty },
      { text: cells[3], bold, align: "right", oneLine: true, dots: total },
    ],
  });
  return [
    row(["Item", "Price", "Qty", "Amount"], true),
    ...lines.map((l) => row([withVariant(l), l.unitPrice, String(l.quantity), l.lineTotal])),
  ];
}

const BILLS: Record<
  Exclude<BillFormat, "classic">,
  (b: BillTicket, label: KotLabel, width: PaperWidth) => PaperRow[]
> = {
  itemised: (b, label, width) => [
    centred(b.businessName.toUpperCase(), "l", true),
    ...b.addressLines.map((a) => centred(a, "m")),
    ...(b.gstin ? [centred(`GSTIN: ${b.gstin}`, "m")] : []),
    ...copyLabel(label),
    GAP,
    pair(`D: ${formatTicketStamp(b.issuedAt)}`, `Type: ${serviceType(b.tableLabel)}`, "s"),
    pair(`Bill No: ${b.billNumber}`, b.paymentMode ? `Payment: ${PAYMENT_MODE_LABEL[b.paymentMode]}` : "", "s"),
    pair(isParcel(b.tableLabel) ? place(b.tableLabel) : `Table No: ${tableNo(b.tableLabel)}`, `Token: ${b.token}`, "s"),
    GAP,
    ...billTable(b.lines, width),
    DASHES,
    ...sums(b).map(([l, v]) => amount(`${l}:`, v, "m", width)),
    amount("Total:", b.total, "l", width, true),
    DASHES,
    ...billFoot(b),
  ],

  compact: (b, label, width) => [
    centred(b.businessName, "m", true),
    ...(b.addressLines.length > 0 ? [centred(b.addressLines.join(", "), "s")] : []),
    ...(b.gstin ? [centred(`GSTIN ${b.gstin}`, "s")] : []),
    ...copyLabel(label),
    RULE,
    pair(`Bill #${b.billNumber} | Token ${b.token}`, place(b.tableLabel), "s"),
    text(formatTicketTime(b.issuedAt) + (b.paymentMode ? ` | ${PAYMENT_MODE_LABEL[b.paymentMode]}` : ""), "s"),
    RULE,
    // The price of one only where the amount does not already say it.
    ...b.lines.map((l) =>
      amount(
        `${l.quantity} x ${withVariant(l)}${l.quantity === 1 ? "" : ` @ ${l.unitPrice}`}`,
        l.lineTotal,
        "s",
        width,
      ),
    ),
    RULE,
    ...sums(b).map(([l, v]) => amount(l, v, "s", width)),
    amount("TOTAL", b.total, "m", width, true),
    ...billFoot(b),
  ],

  bold: (b, label, width) => [
    centred(b.businessName, "l", true),
    ...b.addressLines.map((a) => centred(a, "s")),
    ...(b.gstin ? [centred(`GSTIN ${b.gstin}`, "s")] : []),
    ...copyLabel(label),
    RULE,
    pair(place(b.tableLabel), `Token ${b.token}`, "l", true),
    pair(`Bill #${b.billNumber}`, formatTicketTime(b.issuedAt), "s"),
    RULE,
    ...b.lines.flatMap((l) => [
      amount(withVariant(l), l.lineTotal, "m", width, true),
      text(`${l.quantity} x ${l.unitPrice}`, "s"),
    ]),
    RULE,
    ...sums(b).map(([l, v]) => amount(l, v, "m", width)),
    GAP,
    totalBar(b.total, width),
    ...(b.paymentMode ? [centred(`Paid by ${PAYMENT_MODE_LABEL[b.paymentMode]}`, "m", true)] : []),
    ...billFoot(b),
  ],
};

// ── Kitchen tickets ─────────────────────────────────────────────────────────

interface KotSlip {
  c: KotContents;
  businessName: string;
  width: PaperWidth;
  /** The time, with its day if that is not today. */
  at: string;
}

/** Everything a cook must not miss, the same in every format. */
function warnings(c: KotContents, label: KotLabel): PaperRow[] {
  return [
    ...(c.seq > 1 ? [banner(`ROUND ${c.seq} - NEW ITEMS`, "m")] : []),
    ...(c.isRunning ? [banner("RUNNING TABLE", "m")] : []),
    ...(c.updated ? [banner("UPDATED KOT", "m"), centred("Use this instead of the earlier one", "s", true)] : []),
    ...copyLabel(label),
  ];
}

const quantityFirst = (items: KotLine[], size: PaperSize, noteSize: PaperSize, width: PaperWidth): PaperRow[] => {
  const dots = column(items.map((i) => `${i.quantity}x`), size, width);
  return items.flatMap((i): PaperRow[] => [
    {
      kind: "text",
      size,
      cells: [{ text: `${i.quantity}x`, bold: true, dots, oneLine: true }, { text: withVariant(i), bold: true }],
    },
    ...(i.note
      ? [{ kind: "text", size: noteSize, cells: [{ text: "", dots }, { text: `>> ${i.note}`, bold: true }] } as PaperRow]
      : []),
  ]);
};

const KOTS: Record<
  Exclude<KotFormat, "classic">,
  {
    head: (s: KotSlip) => PaperRow[];
    items: (items: KotLine[], s: KotSlip) => PaperRow[];
    foot: (items: KotLine[]) => PaperRow[];
  }
> = {
  ticket: {
    head: ({ c, businessName }) => [
      centred(businessName.toUpperCase(), "l", true),
      centred(serviceType(c.tableLabel), "m", true),
      ...(c.customer ? [centred(c.customer, "m", true)] : []),
      centred(`Ticket No: KOT-${c.kotNumber}`, "m", true),
      centred(
        `KOT Date: ${formatTicketStamp(c.at)} | ${isParcel(c.tableLabel) ? place(c.tableLabel) : `Table: ${tableNo(c.tableLabel)}`}`,
        "s",
        true,
      ),
      centred(`Token: ${c.token}`, "m", true),
    ],
    items: (items, { width }) => {
      const dots = column(["Qty", ...items.map((i) => String(i.quantity))], "m", width);
      const row = (name: string, quantity: string): PaperRow => ({
        kind: "text",
        size: "m",
        cells: [
          { text: name, bold: true },
          { text: quantity, bold: true, align: "right", oneLine: true, dots },
        ],
      });
      return [
        RULE,
        row("Item", "Qty"),
        ...items.flatMap((i) => [
          row(withVariant(i), String(i.quantity)),
          ...(i.note ? [text(`>> ${i.note}`, "m", { bold: true })] : []),
        ]),
      ];
    },
    foot: (items) => [
      RULE,
      centred(`Total Items: ${items.length} | Total Qty: ${sumQuantity(items)}`, "m", true),
    ],
  },

  large: {
    head: ({ c, at }) => [
      banner(place(c.tableLabel).toUpperCase(), "xl"),
      ...(c.customer ? [centred(c.customer, "l", true)] : []),
      pair(`Token ${c.token}`, `KOT #${c.kotNumber}`, "l", true),
      pair(at, serviceType(c.tableLabel), "m"),
    ],
    items: (items, { width }) => [RULE, ...quantityFirst(items, "l", "m", width)],
    foot: (items) => [RULE, pair("Items", String(sumQuantity(items)), "m", true)],
  },

  compact: {
    head: ({ c, at }) => [
      pair(place(c.tableLabel), `Token ${c.token}`, "m", true),
      ...(c.customer ? [text(c.customer, "m", { bold: true })] : []),
      pair(at, `KOT #${c.kotNumber}`, "s"),
    ],
    items: (items, { width }) => [DASHES, ...quantityFirst(items, "m", "s", width)],
    foot: (items) => [DASHES, text(`Items: ${sumQuantity(items)}`, "s")],
  },
};
