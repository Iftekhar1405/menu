import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { fromBase64 } from "./base64";

it("reads what the server writes, at every length", () => {
  for (let n = 0; n < 200; n++) {
    const b = randomBytes(n);
    expect(Buffer.from(fromBase64(b.toString("base64"))).equals(b)).toBe(true);
  }
});

it("refuses what is not base64 rather than print nonsense", () => {
  expect(() => fromBase64("abc*")).toThrow("damaged");
});
