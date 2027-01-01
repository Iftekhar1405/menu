import {
  PAPER,
  PAPER_LINE_HEIGHT,
  paperRows,
  type KotPaper,
  type PaperWidth,
  type PrintedOn,
} from "@menu/shared";
import { classicLines } from "@/lib/printing/formats";

/**
 * A slip as it will print, at whatever width it is given.
 *
 * Sizes are in printer dots, as a share of the paper's width. Black on white
 * in either theme, because paper is.
 */
export function PaperPreview({ paper, on }: { paper: KotPaper; on: PrintedOn }) {
  const rows = paperRows(paper, on);
  const p = PAPER[on.width];
  const dots = (n: number) => `${(n / p.dots) * 100}cqw`;

  return (
    <div aria-hidden="true" className="bg-white text-black [container-type:inline-size]">
      <div style={{ padding: `${dots(20)} ${dots(p.margin)}` }}>
        {rows === null ? (
          <Classic lines={classicLines(paper, on.width)} width={on.width} />
        ) : (
          rows.map((row, i) => {
            if (row.kind === "gap") return <div key={i} style={{ height: dots(p.gap) }} />;
            if (row.kind === "rule") {
              return (
                <div key={i} className="flex items-center" style={{ height: dots(p.gap) }}>
                  <div className={`w-full border-t border-black ${row.dashed ? "border-dashed" : ""}`} />
                </div>
              );
            }
            return (
              <div
                key={i}
                className={`flex ${row.inverse ? "bg-black text-white" : ""}`}
                style={{
                  fontFamily: "'Noto Sans', Arial, sans-serif",
                  fontSize: dots(p.size[row.size]),
                  lineHeight: PAPER_LINE_HEIGHT,
                  ...(row.inverse ? { padding: `0 ${dots(p.gap / 2)}`, marginBottom: dots(4) } : {}),
                }}
              >
                {row.cells.map((cell, j) => (
                  <span
                    key={j}
                    className={cell.oneLine ? "whitespace-nowrap" : "break-words"}
                    style={{
                      flex: cell.dots === undefined ? "1 1 0" : `0 0 ${dots(cell.dots)}`,
                      minWidth: 0,
                      textAlign: cell.align ?? "left",
                      fontWeight: cell.bold ? 700 : 400,
                    }}
                  >
                    {cell.text}
                  </span>
                ))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function Classic({ lines, width }: { lines: string[]; width: PaperWidth }) {
  const { dots, margin } = PAPER[width];
  // Its columns are 12 dots, and a monospaced letter is 0.6 of its size.
  const size = ((dots - 2 * margin) / (width === 80 ? 48 : 32) / 0.602 / dots) * 100;
  return (
    <pre style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: `${size}cqw`, lineHeight: 1.3 }}>
      {lines.join("\n")}
    </pre>
  );
}
