import { describe, expect, it } from "vitest";
import { applyVoids, type KotContents } from "./kot";
import { encodeKotPaper } from "./escpos/kot-tickets";
import {
  editOrderItemSchema, lineAmount, parsePrice, parseQuantity, quantitySchema, staffOrderSchema, sumQuantity,
} from "./quantity";

describe("quantities", () => {
  it("takes parts of a dish, to two places", () => {
    for (const q of [0.25, 0.5, 1, 1.15, 2.75, 99]) expect(quantitySchema.safeParse(q).success).toBe(true);
    for (const q of [0, -1, 0.125, 99.5, NaN]) expect(quantitySchema.safeParse(q).success).toBe(false);
  });

  it("adds up without floating-point crumbs", () => {
    expect(sumQuantity([{ quantity: 0.1 }, { quantity: 0.2 }])).toBe(0.3);
    expect(lineAmount("99.99", 0.25)).toBe(25);
    expect(lineAmount("60.00", 1.5)).toBe(90);
  });

  it("reads what a person types, and refuses the rest", () => {
    expect(parseQuantity(" 0,25 ")).toBe(0.25);
    expect(parseQuantity("")).toBeNull();
    expect(parseQuantity("two")).toBeNull();
    expect(parsePrice("0")).toBe(0);
    expect(parsePrice("-1")).toBeNull();
    expect(parsePrice("10.999")).toBeNull();
  });

  it("prints a KOT unless told not to, and refuses an edit of nothing", () => {
    const item = { itemId: "3f0e8a52-7c0e-4a5e-9f4e-0d6f3a1b2c3d", quantity: 0.5 };
    expect(staffOrderSchema.parse({ items: [item] }).printKot).toBe(true);
    expect(editOrderItemSchema.safeParse({}).success).toBe(false);
  });
});

describe("part quantities and notes on paper", () => {
  const kot: KotContents = {
    token: 1, tableLabel: "4", kotNumber: 2, seq: 1, isRunning: false, note: null, at: "2026-12-30T10:00:00.000Z",
    items: [{ quantity: 1.5, name: "Dal", variant: null, note: "no garlic" }],
  };
  const text = (c: KotContents) =>
    String.fromCharCode(...encodeKotPaper({ kind: "kot", contents: c, label: "none", cancelled: [] }, 80));

  it("prints the line's note under it", () => {
    expect(text(kot)).toMatch(/1\.5 x Dal\n[^\n]*>> no garlic/);
    expect(text(kot)).not.toContain("UPDATED");
  });

  it("says when it replaces an earlier KOT", () => {
    expect(text({ ...kot, updated: true })).toContain("*** UPDATED KOT ***");
  });

  it("takes part of a line off", () => {
    const gone = { ...kot, items: [{ quantity: 0.3, name: "Dal", variant: null }] };
    expect(applyVoids(kot, [gone]).remaining[0]!.quantity).toBe(1.2);
  });
});
