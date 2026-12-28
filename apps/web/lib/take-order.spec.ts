import { describe, expect, it } from "vitest";
import type { PublicMenu } from "@menu/shared";
import { choicesIn } from "./take-order";

const menu = {
  categories: [
    {
      id: "c1", name: "Starters",
      items: [
        { id: "i1", name: "Paneer Tikka", price: null, variants: [{ id: "v1", name: "Half", price: "120.00" }, { id: "v2", name: "Full", price: "220.00" }] },
        { id: "i2", name: "Papad", price: "30.00", variants: [] },
      ],
    },
    { id: "c2", name: "पेय", items: [{ id: "i3", name: "चाय", price: "20.00", variants: [] }] },
  ],
} as unknown as PublicMenu;
const keys = (q?: string) => choicesIn(menu, q).flatMap((g) => g.choices.map((c) => c.key));

describe("choicesIn", () => {
  it("lists each size as its own thing to order", () => {
    expect(keys()).toEqual(["i1:v1", "i1:v2", "i2:", "i3:"]);
  });
  it("finds by any part of the dish, size or section, in any order", () => {
    expect(keys("full pan")).toEqual(["i1:v2"]);
    expect(keys("starters")).toEqual(["i1:v1", "i1:v2", "i2:"]);
    expect(keys("चाय")).toEqual(["i3:"]);
  });
  it("leaves out a section with nothing in it", () => {
    expect(choicesIn(menu, "papad").map((g) => g.name)).toEqual(["Starters"]);
    expect(choicesIn(menu, "pizza")).toEqual([]);
  });
});
