import { describe, expect, it } from "vitest";
import { billNotice } from "./bill";

describe("billNotice", () => {
  it("names the PC the paper comes out of", () => {
    expect(billNotice("table 4", { sentTo: "Counter PC" })).toBe("Bill for table 4 sent to Counter PC.");
  });
  it("says why there is a PDF and no paper", () => {
    expect(billNotice("4", { sentTo: null, why: "not-ready", machine: "Counter PC" })).toContain("Counter PC is not ready");
    expect(billNotice("4", { sentTo: null, why: "not-chosen" })).toContain("Settings, Printing");
  });
  it("says nothing in a shop with no printer", () => {
    expect(billNotice("4", { sentTo: null, why: "no-printer" })).toBeNull();
  });
});
