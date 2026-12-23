import { describe, expect, it } from "vitest";
import type { KotContents } from "../kot";
import { encodeKotPaper, type KotPaper } from "./kot-tickets";
import { encodeTicket } from "./tickets";

const contents: KotContents = {
  token: 14,
  tableLabel: "7",
  kotNumber: 31,
  seq: 2,
  isRunning: true,
  note: "less spicy please, and no coriander on anything at all",
  at: "2026-12-23T15:12:00.000Z",
  items: [
    { quantity: 2, name: "Chicken Biryani", variant: "Full" },
    { quantity: 1, name: "Hyderabadi Double Ka Meetha With Extra Cream", variant: null },
  ],
};
const kot = (over: Partial<Extract<KotPaper, { kind: "kot" }>> = {}): KotPaper => ({
  kind: "kot",
  contents,
  label: "none",
  cancelled: [],
  ...over,
});

/** The text a person would read, with the commands taken out. */
function read(bytes: Uint8Array): string[] {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 0x1b) i += bytes[i + 1] === 0x40 ? 1 : 2;
    else if (b === 0x1d) i += bytes[i + 1] === 0x56 ? 3 : 2;
    else out += String.fromCharCode(b);
  }
  return out.split("\n");
}
const trimmed = (b: Uint8Array) => read(b).map((l) => l.trim()).filter(Boolean);

describe("a KOT", () => {
  it.each([58, 80] as const)("keeps the approved layout, byte for byte, at %imm", (w) => {
    expect(encodeKotPaper(kot(), w)).toEqual(encodeTicket({ kind: "kitchen", ...contents }, w));
  });

  it("says when it is a reprint", () => {
    expect(trimmed(encodeKotPaper(kot({ label: "reprint" }), 80))).toContain("*** REPRINT ***");
  });

  it("says when it may be a duplicate, wrapped rather than cut on a narrow roll", () => {
    const wide = trimmed(encodeKotPaper(kot({ label: "duplicate" }), 80));
    const narrow = trimmed(encodeKotPaper(kot({ label: "duplicate" }), 58));
    expect(wide).toContain("*** MAY BE A DUPLICATE - CHECK ***");
    expect(narrow.join(" ")).toContain("*** MAY BE A DUPLICATE - CHECK ***");
  });

  it("lists what was cancelled after what is still wanted, and counts only the latter", () => {
    const lines = trimmed(
      encodeKotPaper(kot({ cancelled: [{ quantity: 1, name: "Butter Naan", variant: null }] }), 80),
    );
    const at = (s: string) => lines.findIndex((l) => l.includes(s));
    expect(at("*** CANCELLED ***")).toBeGreaterThan(at("Chicken Biryani"));
    expect(at("1 x Butter Naan")).toBe(at("*** CANCELLED ***") + 1);
    expect(lines.at(-1)).toMatch(/^Items +3$/);
  });
});

describe("a void slip", () => {
  const paper = encodeKotPaper({ kind: "void", contents, label: "none" }, 80);

  it("says CANCELLED in double height before anything else", () => {
    const text = String.fromCharCode(...paper);
    expect(text).toContain("\x1d!\x01" + " ".repeat(15) + "*** CANCELLED ***\n\x1d!\x00");
    expect(trimmed(paper)[1]).toBe("*** CANCELLED ***");
  });

  it("names the order, table, KOT and dishes", () => {
    const all = trimmed(paper).join("\n");
    for (const s of ["TOKEN 14", "TABLE 7", "KOT #31", "2 x Chicken Biryani", "(Full)"]) {
      expect(all).toContain(s);
    }
  });
});

describe("a ticket printed on a later day", () => {
  // 15:12 UTC is 8:42 pm in India, so midnight there is 18:30 UTC.
  const at = (now?: string) => trimmed(encodeKotPaper({ ...kot({ contents: { ...contents, at: "2026-12-23T15:12:00.000Z" } }), now }, 80)).join("\n");
  it("says which day it is from", () => {
    expect(at("2026-12-23T18:31:00.000Z")).toContain("23 Dec");
    expect(at("2026-12-23T18:29:00.000Z")).not.toContain("23 Dec");
    expect(at()).not.toContain("23 Dec");
  });
});

describe("a test ticket", () => {
  it.each([[58, 32], [80, 48]] as const)("carries a ruler exactly as wide as %imm paper", (w, cols) => {
    const lines = read(encodeKotPaper({ kind: "test", businessName: "Taste", stationName: "Kitchen" }, w));
    expect(lines.some((l) => /^[0-9]+$/.test(l) && l.length === cols)).toBe(true);
    expect(lines.join("\n")).toContain(`${w}mm`);
    expect(lines.join("\n")).toContain("Kitchen");
  });

  it("has a line of hindi, so a printer that cannot draw one is found before a dish is", () => {
    const drawn: string[] = [];
    encodeKotPaper({ kind: "test", businessName: "Taste", stationName: "Kitchen" }, 80, (text) => {
      drawn.push(text);
      return null;
    });
    expect(drawn.join(" ")).toMatch(/\p{Script=Devanagari}/u);
  });
});

it.each([[58, 32], [80, 48]] as const)("never overflows a %imm roll", (w, cols) => {
  const long = "Rooftop garden table beside the fountain — the big one, left";
  const wide: KotContents = {
    ...contents,
    tableLabel: long,
    items: [{ quantity: 1, name: "Thali…".repeat(9), variant: long }],
  };
  for (const p of [
    kot({ contents: wide, label: "duplicate", cancelled: wide.items }),
    { kind: "void", contents: wide, label: "duplicate" } as KotPaper,
    { kind: "test", businessName: long, stationName: long } as KotPaper,
  ]) {
    const lines = read(encodeKotPaper(p, w));
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(cols);
    if (p.kind !== "test") expect(lines.join(" ").replace(/\s+/g, " ")).toContain("the big one, left");
  }
});
