import { afterEach, describe, expect, it, vi } from "vitest";
import { readPrintPref, writePrintPref } from "./print-pref";

function storage() {
  const kept = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) },
  });
}
afterEach(() => vi.unstubAllGlobals());

describe("print preferences", () => {
  it("is ticked until unticked, and remembers either way", () => {
    storage();
    expect(readPrintPref("bill")).toBe(true);
    writePrintPref("bill", false);
    expect(readPrintPref("bill")).toBe(false);
    writePrintPref("bill", true);
    expect(readPrintPref("bill")).toBe(true);
  });

  it("keeps bills, new orders and cancellations apart", () => {
    storage();
    writePrintPref("order-kot", false);
    expect(readPrintPref("bill")).toBe(true);
    expect(readPrintPref("cancel-kot")).toBe(true);
  });

  it("falls back to printing where storage is refused", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("denied"); } });
    writePrintPref("bill", false);
    expect(readPrintPref("bill")).toBe(true);
  });
});
