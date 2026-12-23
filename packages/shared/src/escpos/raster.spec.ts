import { describe, expect, it } from "vitest";
import type { KotContents } from "../kot";
import { encodeKotPaper } from "./kot-tickets";
import { needsRaster, rasterBytes, type RasterLine } from "./raster";

describe("needsRaster", () => {
  it.each(['Paneer ₹ café – "x"', "", "2 x Naan", "Paneer 🌶️", "Cafe\u0301"])(
    "leaves %j to the printer's own font",
    (s) => expect(needsRaster(s)).toBe(false),
  );
  it.each(["बिना", "2 x दाल", "தோசை", "½ plate"])("draws %j", (s) => {
    expect(needsRaster(s)).toBe(true);
  });
});

it("sends a bitmap as GS v 0 with its size in bytes and dots", () => {
  const out = rasterBytes({ widthBytes: 48, height: 300, bits: new Uint8Array(48 * 300).fill(0xaa) });
  expect([...out.slice(0, 8)]).toEqual([0x1d, 0x76, 0x30, 0, 48, 0, 300 % 256, 1]);
  expect(out.length).toBe(8 + 48 * 300);
});

const contents: KotContents = {
  token: 14, tableLabel: "छत 2", kotNumber: 31, seq: 1, isRunning: false,
  note: "कम मिर्च", at: "2026-12-23T15:12:00.000Z",
  items: [
    { quantity: 2, name: "दाल मखनी", variant: "हाफ़" },
    { quantity: 1, name: "Butter Naan", variant: null },
  ],
};

describe("a KOT in Hindi", () => {
  const drawn: { text: string; dots: number; tall: boolean }[] = [];
  const raster: RasterLine = (text, o) => {
    drawn.push({ text, dots: o.dots, tall: o.tall });
    return { widthBytes: 1, height: 1, bits: Uint8Array.of(0xff) };
  };
  const text = String.fromCharCode(...encodeKotPaper({ kind: "kot", contents, label: "none", cancelled: [] }, 58, raster));

  it("draws the dish, variant, note and table, and nothing else", () => {
    expect(drawn).toEqual([
      { text: "TABLE छत 2", dots: 384, tall: false },
      { text: "2 x दाल मखनी", dots: 384, tall: true },
      { text: "(हाफ़)", dots: 384, tall: true },
      { text: ">> कम मिर्च", dots: 384, tall: false },
    ]);
  });

  it("still prints English lines as text", () => {
    expect(text).toContain("1 x Butter Naan");
    expect(text).toContain("TOKEN 14");
  });
});

it("says so, with the quantity, when a name cannot be drawn", () => {
  const c = { ...contents, tableLabel: "7", note: null, items: [{ quantity: 3, name: "தோசை", variant: null }] };
  const text = String.fromCharCode(...encodeKotPaper({ kind: "kot", contents: c, label: "none", cancelled: [] }, 80, () => null));
  expect(text).toContain("3 x [name not printable - see board]");
});

describe("a name with something in it the printer has no way to show", () => {
  const onPaper = (name: string, over: Partial<KotContents> = {}) => String.fromCharCode(...encodeKotPaper({
    kind: "kot", label: "none", cancelled: [],
    contents: { ...contents, tableLabel: "7", note: null, items: [{ quantity: 1, name, variant: null }], ...over },
  }, 80, () => null));

  it.each([
    ["Indian Thali 🇮🇳", "1 x Indian Thali\n"],
    ["Combo 1️⃣", "1 x Combo 1\n"],
    ["Paneer → spicy", "1 x Paneer spicy\n"],
    ["● Veg", "1 x Veg\n"],
  ])("loses only the decoration: %s", (name, line) => expect(onPaper(name)).toContain(line));

  it("prints the letters it can and says some are missing", () => {
    expect(onPaper("Masala Dosa தோசை").replace(/\s+/g, " ")).toContain("1 x Masala Dosa [name not printable - see board]");
    expect(onPaper("தோசை 2")).toContain("1 x [name not printable - see board]");
  });

  it("never leaves a gap where a name was", () => {
    expect(onPaper("🍕")).toContain("1 x [name not printable - see board]");
    expect(onPaper("Naan", { tableLabel: "🌿" })).toContain("TABLE [name not printable - see board]");
  });
});

it("sends no bitmap for an English ticket", () => {
  const c = { ...contents, tableLabel: "7", note: null, items: [contents.items[1]!] };
  const never: RasterLine = () => { throw new Error("drew something"); };
  expect(() => encodeKotPaper({ kind: "kot", contents: c, label: "reprint", cancelled: [] }, 80, never)).not.toThrow();
});
