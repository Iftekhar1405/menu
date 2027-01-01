import { describe, expect, it } from "vitest";
import type { PaperRow } from "@menu/shared";
import { drawRows } from "./row-raster";

const row = (text: string, o: object = {}): PaperRow => ({ kind: "text", size: "m", cells: [{ text, ...o }] });
const black = (r: { bits: Uint8Array }) => r.bits.reduce((n, b) => n + b.toString(2).replace(/0/g, "").length, 0);
const inkedColumns = (r: { widthBytes: number; height: number; bits: Uint8Array }) =>
  Array.from({ length: r.widthBytes * 8 }, (_, x) =>
    Array.from({ length: r.height }, (_, y) => r.bits[y * r.widthBytes + (x >> 3)]! & (0x80 >> (x & 7))).some(Boolean));

describe("drawRows", () => {
  it.each([[58, 48], [80, 72]] as const)("fills %imm paper and keeps clear of its edges", (width, bytes) => {
    const r = drawRows([row("Paneer Chilli ".repeat(12)), row("180.00", { align: "right" })], width);
    expect(r.widthBytes).toBe(bytes);
    expect(r.bits.length).toBe(bytes * r.height);
    const cols = inkedColumns(r);
    expect(cols.slice(0, 7).concat(cols.slice(-7))).not.toContain(true);
  });

  it("wraps a name, and never a figure", () => {
    const one = drawRows([row("1")], 80).height;
    expect(drawRows([row("Paneer Chilli ".repeat(12))], 80).height).toBeGreaterThan(one * 2);
    expect(drawRows([row("1234567.00", { dots: 40, oneLine: true })], 80).height).toBe(one);
  });

  it("draws Hindi in both weights, and bold is heavier", () => {
    const thin = black(drawRows([row("पनीर टिक्का")], 80));
    expect(thin).toBeGreaterThan(300);
    expect(black(drawRows([row("पनीर टिक्का", { bold: true })], 80))).toBeGreaterThan(thin);
  });

  it("says so when it has no letters for a name", () => {
    expect(drawRows([row("தோசை")], 80)).toEqual(drawRows([row("[name not printable - see board]")], 80));
    expect(drawRows([row("Dosa 🌶️")], 80)).toEqual(drawRows([row("Dosa")], 80));
  });

  it("prints white on black", () => {
    const r = drawRows([{ ...row("CANCELLED"), inverse: true } as PaperRow], 80);
    expect(black(r)).toBeGreaterThan((r.widthBytes * 8 * r.height) / 2);
  });
});
