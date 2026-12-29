import * as fontkit from "fontkit";
import { DOCUMENT_FONTS } from "../common/document-fonts";
import { escapeXml, round } from "./qr-path";

let fonts: { regular: fontkit.Font; bold: fontkit.Font } | null = null;
function loadFonts() {
  fonts ??= {
    regular: fontkit.openSync(DOCUMENT_FONTS.regular),
    bold: fontkit.openSync(DOCUMENT_FONTS.bold),
  };
  return fonts;
}

export interface SvgTextOptions {
  x: number;
  /** Of the baseline. */
  y: number;
  size: number;
  fill: string;
  bold?: boolean;
  anchor?: "start" | "middle";
  /** Extra space after each letter. */
  track?: number;
  opacity?: number;
}

/**
 * A line of text as outlines rather than a <text> element.
 *
 * A <text> is drawn with whatever fonts the machine has: none on the server,
 * so a card came out with no words on it, and never a Hindi one in a PDF.
 * Outlines look the same in the PNG, the PDF, the SVG and at a print shop.
 */
export function svgText(text: string, o: SvgTextOptions): string {
  const font = loadFonts()[o.bold ? "bold" : "regular"];
  const scale = o.size / font.unitsPerEm;
  const track = o.track ?? 0;
  const { glyphs, positions } = font.layout(text);

  const width =
    positions.reduce((w, p) => w + p.xAdvance * scale + track, 0) - (glyphs.length > 0 ? track : 0);
  let x = o.anchor === "middle" ? o.x - width / 2 : o.x;

  const paths = glyphs.map((g, i) => {
    const p = positions[i]!;
    const d = g.path.toSVG();
    const at = `translate(${round(x + p.xOffset * scale)} ${round(o.y - p.yOffset * scale)}) scale(${scale} ${-scale})`;
    x += p.xAdvance * scale + track;
    return d === "" ? "" : `<path transform="${at}" d="${d}"/>`;
  });

  const opacity = o.opacity === undefined ? "" : ` opacity="${o.opacity}"`;
  return `<g aria-label="${escapeXml(text)}" fill="${o.fill}"${opacity}>${paths.join("")}</g>`;
}
