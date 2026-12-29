import { Resvg } from "@resvg/resvg-js";
import { describe, expect, it } from "vitest";
import { buildCardSvg } from "./card.svg";
import { buildCompactCellSvg } from "./compact.svg";

/** As the server draws it: a machine with no fonts installed. */
const draw = (svg: string) =>
  Buffer.from(
    new Resvg(svg, { font: { loadSystemFonts: false } }).render().pixels,
  );

const url = "https://example.com/t/abc";

describe("card text on a server with no fonts", () => {
  it("shows the table's name on the full card", async () => {
    const card = (tableLabel: string) => buildCardSvg({ businessName: "Cafe", tableLabel, url });
    expect(draw(await card("7")).equals(draw(await card("17")))).toBe(false);
  });

  it("shows the business name, in Hindi too", async () => {
    const card = (businessName: string) => buildCardSvg({ businessName, url });
    expect(draw(await card("शर्मा ढाबा")).equals(draw(await card("गुप्ता ढाबा")))).toBe(false);
  });

  it("shows the table's name on the compact cell", async () => {
    const cell = (tableLabel: string) => buildCompactCellSvg({ tableLabel, url });
    expect(draw(await cell("7")).equals(draw(await cell("17")))).toBe(false);
  });
});
