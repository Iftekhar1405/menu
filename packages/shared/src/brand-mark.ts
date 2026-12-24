/**
 * The geometry of the SuperMenu mark — a cloche with two wisps of steam.
 *
 * The mark has to be drawn by four unrelated renderers: React (the app
 * chrome), an SVG string (the printed QR card), pdfkit primitives (bills and
 * receipts) and resvg (the favicon and app icons). None of them can reference
 * a shared image file — a PDF and a rasterised print asset both resolve an
 * external `href` to nothing — so every one of them redraws the shape. What
 * they can share is the numbers, which live here so the four can never drift.
 *
 * Everything is expressed on a 32-unit square. Callers scale and position with
 * a transform rather than rescaling the numbers themselves.
 *
 * The one copy these numbers cannot reach is apps/web/public/mark.svg, which
 * is a standalone artwork file (every other static asset is generated from
 * it). Change the two together.
 */

/** The side of the grid everything below is measured on. */
export const MARK_SIZE = 32;

/** Corner radius of the tile the glyph sits on, in grid units. */
export const MARK_TILE_RADIUS = 8;

/** The taller, right-hand wisp of steam. Stroked, not filled. */
export const MARK_STEAM_TALL =
  "M17.4 4C19.5 5.6 19.6 8.2 17 10.4C16.2 11.4 16.4 12.6 17.1 13.5";
export const MARK_STEAM_TALL_WIDTH = 1.5;

/** The shorter, left-hand wisp. */
export const MARK_STEAM_SHORT =
  "M13.8 6.8C14.6 7.7 14.5 10 13 11.9C12.3 12.6 12.5 13.7 13.1 14.5";
export const MARK_STEAM_SHORT_WIDTH = 1.15;

/** The handle on top of the dome. */
export const MARK_KNOB = { cx: 16, cy: 15.75, r: 1.75 } as const;

/** The dome itself: a half ellipse closed along its base. Filled. */
export const MARK_DOME = "M5.55 24.85A10.45 8.4 0 0 1 26.45 24.85Z";

/** The tray the dome rests on. */
export const MARK_PLATE = {
  x: 4.05,
  y: 25.8,
  width: 23.9,
  height: 2.15,
  radius: 1.07,
} as const;

/**
 * The highlight across the dome. Stroked.
 *
 * Drops out below roughly 20px, where it is a sub-pixel line, which is why it
 * is a separate colour from the body rather than part of the dome path.
 */
export const MARK_GLEAM = "M13.5 18.05A7.6 6.9 0 0 0 8.5 23.3";
export const MARK_GLEAM_WIDTH = 1.05;

export interface MarkSvgOptions {
  /** Top-left corner of the tile, in the caller's own coordinate system. */
  x: number;
  y: number;
  /** Side of the tile in the caller's units. */
  size: number;
  /** Tile fill. */
  tile: string;
  /** Cloche fill. */
  glyph: string;
  /** Highlight stroke. Omit to leave the dome plain. */
  gleam?: string;
  opacity?: number;
}

/**
 * The mark as an SVG fragment, scaled and placed.
 *
 * Returns a `<g>` rather than a whole `<svg>` so it can be dropped into a
 * larger document — which is the only way the QR card can carry it.
 */
export function markSvgMarkup(opts: MarkSvgOptions): string {
  const u = opts.size / MARK_SIZE;
  const t = (n: number) => n.toFixed(4);
  const gleam = opts.gleam
    ? `<path d="${MARK_GLEAM}" fill="none" stroke="${opts.gleam}"
          stroke-width="${MARK_GLEAM_WIDTH}" stroke-linecap="round"/>`
    : "";

  return `<g transform="translate(${t(opts.x)} ${t(opts.y)}) scale(${t(u)})"${
    opts.opacity === undefined ? "" : ` opacity="${opts.opacity}"`
  }>
    <rect width="${MARK_SIZE}" height="${MARK_SIZE}" rx="${MARK_TILE_RADIUS}" fill="${opts.tile}"/>
    <path d="${MARK_STEAM_TALL}" fill="none" stroke="${opts.glyph}"
          stroke-width="${MARK_STEAM_TALL_WIDTH}" stroke-linecap="round"/>
    <path d="${MARK_STEAM_SHORT}" fill="none" stroke="${opts.glyph}"
          stroke-width="${MARK_STEAM_SHORT_WIDTH}" stroke-linecap="round"/>
    <circle cx="${MARK_KNOB.cx}" cy="${MARK_KNOB.cy}" r="${MARK_KNOB.r}" fill="${opts.glyph}"/>
    <path d="${MARK_DOME}" fill="${opts.glyph}"/>
    <rect x="${MARK_PLATE.x}" y="${MARK_PLATE.y}" width="${MARK_PLATE.width}"
          height="${MARK_PLATE.height}" rx="${MARK_PLATE.radius}" fill="${opts.glyph}"/>
    ${gleam}
  </g>`;
}
