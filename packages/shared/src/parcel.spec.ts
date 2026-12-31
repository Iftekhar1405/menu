import { describe, expect, it } from "vitest";
import { parcelCustomerSchema, placeName } from "./parcel";

describe("placeName", () => {
  it("does not sit a parcel at a table", () => {
    expect(placeName("4")).toBe("Table 4");
    expect(placeName("Parcel")).toBe("Parcel");
    expect(placeName("parcel 2")).toBe("parcel 2");
    expect(placeName("Parcels corner")).toBe("Table Parcels corner");
  });
});

describe("a parcel's customer", () => {
  it("can be left out, cleared, or given a number however it is written", () => {
    for (const customerPhone of [undefined, null, "", "9800011122", "+91 98000-11122"]) {
      expect(parcelCustomerSchema.safeParse({ customerPhone }).success).toBe(true);
    }
    expect(parcelCustomerSchema.safeParse({ customerPhone: "ask Ravi" }).success).toBe(false);
  });
});
