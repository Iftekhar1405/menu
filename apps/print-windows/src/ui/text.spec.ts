import { describe, expect, it } from "vitest";
import type { AppView } from "../app/view";
import { explain, headline, text } from "./text";

const view = (v: Partial<AppView>): AppView => ({
  screen: "running", stationName: "Kitchen PC", status: "working", detail: null, journalDamaged: false,
  printer: null, recent: [], missed: [], failed: [], updateNeeded: false, version: "0.1.0", ...v,
});

describe("the app's words", () => {
  it("says everything in both languages", () => {
    expect(Object.keys(text.hi).sort()).toEqual(Object.keys(text.en).sort());
    for (const lang of ["en", "hi"] as const)
      for (const [key, words] of Object.entries(text[lang])) expect(words.trim(), `${lang}.${key}`).not.toBe("");
  });

  it("fills the same gaps in both languages", () => {
    const gaps = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(text.en) as (keyof typeof text.en)[])
      expect(gaps(text.hi[key]), key).toEqual(gaps(text.en[key]));
  });

  it("never claims that paper came out", () => {
    expect(JSON.stringify(text.en)).not.toMatch(/paper came out|successfully printed/i);
    expect(text.en.setupPaper).toMatch(/may not notice/);
  });

  it.each([
    'The printer "EPSON" is not installed on this PC',
    "Could not reach the printer at 10.0.0.5:9100",
    "The printer is not responding",
    "Removed from the printer's queue",
    "The PC stopped while this was printing",
    "Taken out of a stuck printer queue",
    "Windows did not accept the ticket (Windows error 5)",
    "This PC was offline for too long",
    "That code is wrong or has expired. Make a new one in Settings → Printing.",
  ])("explains in Hindi: %s", (why) => {
    expect(explain("en", why)).toBe(why);
    expect(explain("hi", why)).toMatch(/[\u0900-\u097f]/);
  });

  it("keeps the name and address inside an explanation", () => {
    expect(explain("hi", 'The printer "EPSON" is not installed on this PC')).toContain("EPSON");
    expect(explain("hi", "Could not reach the printer at 10.0.0.5:9100")).toContain("10.0.0.5:9100");
  });

  it("passes on what it has no words for", () => {
    expect(explain("hi", "Something new")).toBe("Something new");
  });

  it("has words as well as a colour for every state", () => {
    expect(headline("en", view({}))).toEqual({ tone: "ok", words: "Working" });
    expect(headline("en", view({ status: "offline" })).tone).toBe("offline");
    expect(headline("en", view({ status: "printer-problem" })).tone).toBe("problem");
    expect(headline("en", view({ screen: "pair" }))).toMatchObject({ tone: "offline", words: text.en.notConnected });
    expect(headline("en", view({ screen: "setup" }))).toMatchObject({ tone: "offline", words: text.en.noPrinter });
  });
});
