import {
  PAPER,
  PAPER_LINE_HEIGHT,
  printable,
  withoutDecoration,
  withoutSymbols,
  type DrawRows,
  type PaperCell,
} from "@menu/shared";
import { breakLines, outline, rasterise, shape, widthOf } from "./line-raster";

/** The text as typed if the font has it all, else as much as can be shown. */
function drawable(text: string, bold: boolean): string {
  const clean = withoutDecoration(text);
  for (const t of [clean, withoutSymbols(clean)]) {
    if ((t !== "" || text.trim() === "") && shape(t, bold)) return t;
  }
  return printable(clean, text);
}

/** A whole slip as dots: the formats in @menu/shared's paper-formats.ts. */
export const drawRows: DrawRows = (rows, width) => {
  const { dots, margin, gap, size: sizes } = PAPER[width];
  const room = dots - 2 * margin;
  const svg: string[] = [];
  let y = 0;

  for (const row of rows) {
    if (row.kind === "gap") {
      y += gap;
      continue;
    }
    if (row.kind === "rule") {
      const at = y + gap / 2;
      svg.push(
        `<path d="M${margin} ${at}H${dots - margin}" stroke="#000" stroke-width="2"${row.dashed ? ' stroke-dasharray="6 4"' : ""}/>`,
      );
      y += gap;
      continue;
    }

    const size = sizes[row.size];
    const lineHeight = Math.ceil(size * PAPER_LINE_HEIGHT);
    const fixed = row.cells.reduce((n, c) => n + (c.dots ?? 0), 0);
    const open = row.cells.filter((c) => c.dots === undefined).length;
    // Nothing may touch the edge of a black bar.
    const pad = row.inverse ? gap / 2 : 0;
    const share = open === 0 ? 0 : Math.max(size, (room - 2 * pad - fixed) / open);

    let x = margin + pad;
    let tallest = 1;
    const drawn: string[] = [];
    for (const cell of row.cells) {
      const cellWidth = cell.dots ?? share;
      const lines = setCell(cell, cellWidth, size);
      lines.forEach(({ glyphs, scale }, i) => {
        const spare = cellWidth - widthOf(glyphs) * scale;
        const left = cell.align === "right" ? spare : cell.align === "center" ? spare / 2 : 0;
        // Three quarters down leaves room for the signs under a letter.
        drawn.push(outline(glyphs, x + left, y + lineHeight * (i + 0.74), scale));
      });
      tallest = Math.max(tallest, lines.length);
      x += cellWidth;
    }
    const height = tallest * lineHeight;
    if (row.inverse) {
      svg.push(`<rect x="${margin}" y="${y}" width="${room}" height="${height}"/><g fill="#fff">${drawn.join("")}</g>`);
      // Two bars in a row stay two bars.
      y += height + 4;
    } else {
      svg.push(...drawn);
      y += height;
    }
  }
  return rasterise(svg.join(""), dots, Math.max(1, Math.ceil(y)));
};

function setCell(cell: PaperCell, width: number, size: number) {
  const bold = cell.bold ?? false;
  const text = drawable(cell.text, bold);
  const scale = size / 1000;
  if (cell.oneLine) {
    const glyphs = shape(text, bold)!;
    return [{ glyphs, scale: Math.min(scale, width / Math.max(1, widthOf(glyphs))) }];
  }
  return breakLines(text, width / scale, bold).map((l) => ({ glyphs: shape(l, bold)!, scale }));
}
