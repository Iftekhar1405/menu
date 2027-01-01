import { describe, expect, it } from "vitest";
import { BILL_FORMATS, KOT_FORMATS } from "../enums";
import type { KotContents } from "../kot";
import { businessUpdateSchema } from "../schemas";
import { encodeKotPaper, type KotPaper } from "./kot-tickets";
import { encodePaper, paperRows, type PrintedOn } from "./paper-formats";
import type { BillTicket } from "./tickets";

const contents: KotContents = {
  token: 14,
  tableLabel: "Table 7",
  kotNumber: 31,
  seq: 2,
  isRunning: true,
  updated: true,
  note: "less spicy",
  at: "2026-12-23T15:12:00.000Z",
  items: [
    { quantity: 2, name: "Chicken Biryani", variant: "Full", note: "no onion" },
    { quantity: 0.5, name: "Dal", variant: null },
  ],
};
const bill: BillTicket = {
  kind: "bill",
  businessName: "Taste of Hyderabad",
  addressLines: ["12 Banjara Hills"],
  gstin: "36AABCT1234K1Z5",
  billNumber: 208,
  tableLabel: "7",
  token: 14,
  issuedAt: "2026-10-04T16:01:00.000Z",
  taxLine: "GST 5% (incl.)",
  subtotal: "1223.81",
  taxTotal: "61.19",
  serviceCharge: "64.50",
  serviceChargeRate: "5",
  roundOff: "-0.19",
  total: "1349.31",
  receiptFooter: "Thank you\nVisit again",
  paymentMode: "upi",
  lines: [
    { name: "Chicken Biryani", variant: "Full", quantity: 2, unitPrice: "320.00", lineTotal: "640.00" },
    { name: "Mutton Haleem", variant: null, quantity: 1, unitPrice: "645.00", lineTotal: "645.00" },
  ],
};
const on = (format: string, width: 58 | 80 = 80): PrintedOn => ({
  width, businessName: "Taste of Hyderabad", billFormat: format, kotFormat: format,
});
const read = (p: KotPaper & { now?: string }, format: string, width: 58 | 80 = 80) =>
  paperRows(p, on(format, width))!.flatMap((r) => (r.kind === "text" ? r.cells.map((c) => c.text) : [])).join("\n");

const drawnBills = BILL_FORMATS.filter((f) => f !== "classic");
const drawnKots = KOT_FORMATS.filter((f) => f !== "classic");

describe.each(drawnBills)("the %s bill", (format) => {
  const text = read({ kind: "bill", bill, label: "none" }, format);

  it("says everything a bill must", () => {
    for (const s of [
      "36AABCT1234K1Z5", "208", "14", "7", "Chicken Biryani (Full)", "320.00", "640.00", "645.00", "1223.81",
      "GST 5% (incl.)", "61.19", "Service charge 5%", "64.50", "Round off", "-0.19", "1349.31", "UPI",
      "This is a receipt, not a GST tax invoice.", "Service charge is voluntary. Ask us to remove it.",
      "Thank you", "Visit again",
    ]) expect(text).toContain(s);
    expect(text.toLowerCase()).toContain("taste of hyderabad");
  });

  it("leaves out what does not apply, and says when it is a copy", () => {
    const plain = { ...bill, gstin: null, taxLine: null, serviceCharge: "0.00", roundOff: "0.00", paymentMode: null };
    expect(read({ kind: "bill", bill: plain, label: "none" }, format)).not.toMatch(/GSTIN|voluntary|Service|Round off|UPI|Payment/);
    expect(read({ kind: "bill", bill, label: "reprint" }, format)).toContain("REPRINT");
  });

  it.each([58, 80] as const)("leaves a name room beside its figures at %imm", (width) => {
    const big = { ...bill, lines: [{ ...bill.lines[0]!, unitPrice: "9999.00", lineTotal: "19998.00" }] };
    for (const r of paperRows({ kind: "bill", bill: big, label: "none" }, on(format, width))!) {
      if (r.kind !== "text") continue;
      const fixed = r.cells.reduce((n, c) => n + (c.dots ?? 0), 0);
      expect(fixed).toBeLessThan(width === 58 ? 270 : 420);
    }
  });
});

describe.each(drawnKots)("the %s kitchen ticket", (format) => {
  const kot: KotPaper = { kind: "kot", contents, label: "duplicate", cancelled: [{ quantity: 1, name: "Naan", variant: null }] };

  it("says everything a cook must know, and no price", () => {
    const text = read(kot, format);
    for (const s of ["14", "31", "Chicken Biryani (Full)", "0.5", ">> no onion", ">> less spicy", "ROUND 2 - NEW ITEMS",
      "RUNNING TABLE", "UPDATED KOT", "MAY BE A DUPLICATE - CHECK", "2.5"]) expect(text).toContain(s);
    expect(text.indexOf("CANCELLED")).toBeGreaterThan(text.indexOf("Dal"));
    expect(text.indexOf("Naan")).toBeGreaterThan(text.indexOf("CANCELLED"));
    expect(text).not.toMatch(/\d\.\d\d/);
    expect(text).not.toMatch(/table:? table/i);
  });

  it("begins a void slip with CANCELLED", () => {
    expect(read({ kind: "void", contents, label: "none" }, format)).toMatch(/^CANCELLED/);
  });

  it("says a parcel is one, and who it is for", () => {
    const text = read({ ...kot, contents: { ...contents, tableLabel: "Parcel", customer: "Asha" } }, format);
    expect(text).toMatch(/parcel/i);
    expect(text).toContain("Asha");
    expect(text).not.toMatch(/table:? parcel|dine in/i);
  });

  it("says which day it is from, on a later one", () => {
    expect(read({ ...kot, now: "2026-12-24T10:00:00.000Z" }, format)).toMatch(/23 Dec|23-12-26/);
  });
});

describe("encodePaper", () => {
  const kot: KotPaper = { kind: "kot", contents, label: "none", cancelled: [] };
  const rows = () => ({ widthBytes: 72, height: 300, bits: new Uint8Array(72 * 300).fill(7) });

  it.each(["classic", "not a format"])("prints %s in the printer's own letters", (f) => {
    expect(encodePaper(kot, on(f), { line: () => null, rows })).toEqual(encodeKotPaper(kot, 80));
  });

  it("sends a drawn slip in short bands, all of it, and cuts", () => {
    const bytes = encodePaper(kot, on("ticket"), { line: () => null, rows });
    // 2 to reset, three bands with 8 of header each, then the feed and the cut.
    expect(bytes.length).toBe(2 + 3 * 8 + 72 * 300 + 8);
    expect(bytes.filter((b) => b === 7).length).toBe(72 * 300);
  });
});

it("only known formats can be saved", () => {
  expect(businessUpdateSchema.safeParse({ billFormat: "itemised", kotFormat: "ticket" }).success).toBe(true);
  expect(businessUpdateSchema.safeParse({ billFormat: "ticket" }).success).toBe(false);
});
