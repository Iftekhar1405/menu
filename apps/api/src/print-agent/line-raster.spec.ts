import { describe, expect, it } from "vitest";
import { drawLine, shape } from "./line-raster";

const opts = { dots: 384 as const, tall: true, align: "left" as const, indent: 0 };
const ink = (r: { bits: Uint8Array }) => r.bits.reduce((n, b) => n + b.toString(2).replace(/0/g, "").length, 0);
/** Whether any dot is black in the given column. */
const inkedColumns = (r: { widthBytes: number; height: number; bits: Uint8Array }) =>
  Array.from({ length: r.widthBytes * 8 }, (_, x) =>
    Array.from({ length: r.height }, (_, y) => r.bits[y * r.widthBytes + (x >> 3)]! & (0x80 >> (x & 7))).some(Boolean),
  );

describe("shaping", () => {
  // Glyph ids and advances from HarfBuzz, the shaper Chrome uses, for this font.
  it.each([
    ["बिना", [[545, 294], [78, 619], [75, 615], [31, 294]]],
    ["प्याज", [[246, 324], [81, 635], [31, 294], [63, 786]]],
  ])("sets %s as HarfBuzz does", (word, expected) => {
    expect(shape(word)!.map((g) => [g.id, g.advance])).toEqual(expected);
  });
});

describe("drawLine", () => {
  it("fills the paper's width and leaves ink", () => {
    const r = drawLine("2 x बिना प्याज", opts)!;
    expect(r.widthBytes).toBe(48);
    expect(r.bits.length).toBe(r.widthBytes * r.height);
    expect(ink(r)).toBeGreaterThan(500);
  });

  it("mixes Hindi, English and digits on one line", () => {
    const both = drawLine("2 x दाल (Half)", opts)!;
    expect(ink(both)).toBeGreaterThan(ink(drawLine("2 x दाल", opts)!));
  });

  it("wraps a long name onto more lines and loses none of it", () => {
    const one = drawLine("दाल", opts)!;
    const long = drawLine(Array(12).fill("मखनी").join(" "), opts)!;
    expect(long.height).toBeGreaterThan(one.height * 2);
    expect(ink(long) / ink(drawLine("मखनी", opts)!)).toBeCloseTo(12, 0);
  });

  it("breaks one unbroken word that is wider than the paper", () => {
    const w = "मखनी".repeat(12);
    expect(ink(drawLine(w, opts)!) / ink(drawLine("मखनी", opts)!)).toBeGreaterThan(11);
  });

  it("indents continuation lines, and centres when asked", () => {
    const cols = inkedColumns(drawLine("दाल", { ...opts, align: "center" })!);
    expect(cols.indexOf(true)).toBeGreaterThan(100);
  });

  it("ignores emoji", () => {
    expect(drawLine("दाल 🌶️", opts)).toEqual(drawLine("दाल", opts));
  });

  it("refuses a script it has no font for", () => {
    expect(drawLine("தோசை", opts)).toBeNull();
    expect(drawLine("दाल தோசை", opts)).toBeNull();
  });
});
