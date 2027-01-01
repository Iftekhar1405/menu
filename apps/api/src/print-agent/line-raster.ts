import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { withoutDecoration, type Raster, type RasterLine } from "@menu/shared";
import * as fontkit from "fontkit";

/**
 * Text as dots, for the scripts a thermal printer has no letters for.
 *
 * fontkit decides which glyphs go where and resvg only fills their outlines.
 * resvg can lay text out itself, but gets Devanagari wrong: it sets vowel
 * signs on top of the letter beside them.
 */
const FONT_DIR = join(__dirname, "../../assets/fonts");

let fonts: { latin: fontkit.Font; devanagari: fontkit.Font; regular: fontkit.Font } | null = null;
function loadFonts() {
  fonts ??= {
    latin: fontkit.openSync(join(FONT_DIR, "NotoSans-Bold.ttf")),
    devanagari: fontkit.openSync(join(FONT_DIR, "NotoSansDevanagari-Bold.ttf")),
    // Latin and Devanagari both.
    regular: fontkit.openSync(join(FONT_DIR, "NotoSansDevanagariFull-Regular.ttf")),
  };
  return fonts;
}

export interface PlacedGlyph {
  id: number;
  advance: number;
  xOffset: number;
  yOffset: number;
  outline: string;
}

/** Danda, matras, joiners and all: a joiner outside its word breaks the conjunct. */
const DEVANAGARI_RUN = /([\u0900-\u097F\uA8E0-\uA8FF\u200C\u200D]+)/u;

/** The glyphs for one line, in font units, or null if a character has none. */
export function shape(text: string, bold = true): PlacedGlyph[] | null {
  const { latin, devanagari, regular } = loadFonts();
  const out: PlacedGlyph[] = [];
  for (const run of text.split(DEVANAGARI_RUN)) {
    if (run === "") continue;
    const font = !bold ? regular : DEVANAGARI_RUN.test(run) ? devanagari : latin;
    for (const ch of run) {
      if (!/\p{Cf}/u.test(ch) && !font.hasGlyphForCodePoint(ch.codePointAt(0)!)) return null;
    }
    const { glyphs, positions } = font.layout(run);
    // Every font is 1000 units to the em, so the glyphs share a scale.
    glyphs.forEach((g, i) =>
      out.push({
        id: g.id,
        advance: positions[i]!.xAdvance,
        xOffset: positions[i]!.xOffset,
        yOffset: positions[i]!.yOffset,
        outline: g.path.toSVG(),
      }),
    );
  }
  return out;
}

export const widthOf = (glyphs: PlacedGlyph[]) => glyphs.reduce((w, g) => w + g.advance, 0);

/** Whole syllables, so a hard break never parts a letter from its vowel sign. */
const syllables = new Intl.Segmenter("hi", { granularity: "grapheme" });

/** Lines no wider than `room` font units, breaking on spaces where possible. */
export function breakLines(text: string, room: number, bold = true): string[] {
  const fits = (s: string) => widthOf(shape(s, bold)!) <= room;
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const joined = line === "" ? word : `${line} ${word}`;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line !== "") lines.push(line);
    line = "";
    for (const { segment } of syllables.segment(word)) {
      if (line !== "" && !fits(line + segment)) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

export const drawLine: RasterLine = (text, { dots, tall, align, indent }) => {
  const clean = withoutDecoration(text);
  if (clean === "" || shape(clean) === null) return null;

  // Matches the printer's own 24-dot letters, and its double height.
  const size = tall ? 36 : 24;
  const lineHeight = tall ? 52 : 34;
  const scale = size / 1000;
  const lines = breakLines(clean, (dots - indent) / scale);
  const height = lines.length * lineHeight;

  const outlines = lines.map((l, row) => {
    const glyphs = shape(l)!;
    const x = align === "center" ? (dots - widthOf(glyphs) * scale) / 2 : indent;
    // Three quarters down leaves room for the signs under a letter.
    return outline(glyphs, x, row * lineHeight + lineHeight * 0.72, scale);
  });
  return rasterise(outlines.join(""), dots, height);
};

/** One line of glyphs as SVG paths, starting at `x` and standing on `baseline`. */
export function outline(glyphs: PlacedGlyph[], x: number, baseline: number, scale: number): string {
  return glyphs
    .map((g) => {
      const at = `translate(${x + g.xOffset * scale} ${baseline - g.yOffset * scale}) scale(${scale} ${-scale})`;
      x += g.advance * scale;
      return g.outline === "" ? "" : `<path transform="${at}" d="${g.outline}"/>`;
    })
    .join("");
}

/** SVG content on white paper, as the printer's black and white dots. */
export function rasterise(svg: string, dots: number, height: number): Raster {
  const { pixels } = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dots}" height="${height}">` +
      `<rect width="${dots}" height="${height}" fill="#fff"/>${svg}</svg>`,
    { font: { loadSystemFonts: false } },
  ).render();

  const widthBytes = dots / 8;
  const bits = new Uint8Array(widthBytes * height);
  for (let i = 0; i < dots * height; i++) {
    // Black on white, so any one channel is the brightness.
    if (pixels[i * 4]! < 128) bits[Math.floor(i / 8)]! |= 0x80 >> (i % 8);
  }
  return { widthBytes, height, bits };
}
