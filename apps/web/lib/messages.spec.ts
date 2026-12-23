import { describe, expect, it } from "vitest";
import en from "../messages/en";
import hi from "../messages/hi";

/**
 * What the site promises about printing, held to what the product does:
 * kitchen tickets, from a Windows app. It once printed tokens and bills from
 * a Chrome tab, and copy outlives the feature it described.
 */
describe.each([["en", en], ["hi", hi]] as const)("printing, in %s", (_, m) => {
  const text = JSON.stringify(m);
  it("promises no browser printing, token slips or printed bills", () => {
    expect(text).not.toMatch(/chrome|\bedge\b|token slip|टोकन स्लिप|क्रोम/i);
    expect(JSON.stringify(m.features.print)).not.toMatch(/\bbill\b|बिल/i);
  });
  it("names the Windows app where it says how", () => {
    expect(m.features.print.body).toMatch(/Windows/);
    expect(m.features.print.jobs).toHaveLength(3);
  });
});
