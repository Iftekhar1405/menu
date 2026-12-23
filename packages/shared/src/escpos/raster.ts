import { toCp437 } from "./bytes";

/** One bit per dot, rows top to bottom, most significant bit leftmost, 1 = black. */
export interface Raster {
  widthBytes: number;
  height: number;
  bits: Uint8Array;
}

/**
 * Draws text for a printer that has no letters for it.
 *
 * Injected, because drawing needs fonts and this package has neither files
 * nor native code. Wraps to `dots` by itself, and returns null when it has
 * no font for one of the characters.
 */
export type RasterLine = (
  text: string,
  opts: { dots: 384 | 576; tall: boolean; align: "left" | "center"; indent: number },
) => Raster | null;

/**
 * Decoration nobody cooks from: emoji, with the flags, keycaps, skin tones and
 * selectors they are built out of, and control characters.
 */
const DECORATION =
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Cc}\u20E3\uFE00-\uFE0F\u{E0020}-\u{E007F}]/gu;
/** Shows nothing by itself: joiners and spaces. */
const INVISIBLE = /[\p{Cf}\p{Zs}]/gu;

/** The text without what no printer needs to show. */
export function withoutDecoration(s: string): string {
  return s
    .normalize("NFC")
    // Joiners shape Hindi conjuncts, so they stay; a space is a space.
    .replace(DECORATION, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether toCp437 would silently drop something a person would miss. */
export function needsRaster(s: string): boolean {
  for (const ch of s.normalize("NFC").replace(DECORATION, "").replace(INVISIBLE, "")) if (toCp437(ch) === "") return true;
  return false;
}

/** The text without arrows, bullets and the like that the printer lacks. */
export function withoutSymbols(s: string): string {
  return s
    .replace(/\p{S}/gu, (ch) => (toCp437(ch) === "" ? " " : ch))
    .replace(/\s+/g, " ")
    .trim();
}

/** GS v 0, normal size. */
export function rasterBytes(r: Raster): Uint8Array {
  const head = [0x1d, 0x76, 0x30, 0, r.widthBytes & 0xff, r.widthBytes >> 8, r.height & 0xff, r.height >> 8];
  const out = new Uint8Array(head.length + r.bits.length);
  out.set(head);
  out.set(r.bits, head.length);
  return out;
}
