import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, type Crypt } from "./store";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "print-store-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Windows' own encryption, which only the same user on the same PC can undo. */
const crypt = (user: string): Crypt => ({
  encrypt: (s) => Buffer.from(`${user}|${[...s].reverse().join("")}`),
  decrypt: (b) => {
    const [who, s] = b.toString().split("|");
    if (who !== user) throw new Error("Error while decrypting the ciphertext");
    return [...s!].reverse().join("");
  },
});

describe("what the app keeps on this PC", () => {
  it("has nothing at first, and what was saved after a restart", async () => {
    const s = createStore(dir, crypt("a"));
    expect(await s.config()).toEqual({ stationName: null, printer: null, language: null, channel: null });
    expect(await s.token()).toBeNull();
    await s.saveConfig({ stationName: "Kitchen PC", language: "hi" });
    await s.saveToken("secret-token");

    const again = createStore(dir, crypt("a"));
    expect(await again.config()).toMatchObject({ stationName: "Kitchen PC", language: "hi", printer: null });
    expect(await again.token()).toBe("secret-token");
  });

  it("never has the token readable on disk", async () => {
    await createStore(dir, crypt("a")).saveToken("secret-token");
    expect(readFileSync(join(dir, "token.bin"), "utf8")).not.toContain("secret-token");
  });

  it("has no token when the files were copied from another PC", async () => {
    await createStore(dir, crypt("a")).saveToken("secret-token");
    expect(await createStore(dir, crypt("b")).token()).toBeNull();
  });

  it("forgets the token when told to", async () => {
    const s = createStore(dir, crypt("a"));
    await s.saveToken("secret-token");
    await s.saveToken(null);
    expect(await s.token()).toBeNull();
  });

  it("starts afresh from settings it cannot read, and drops a printer it does not understand", async () => {
    writeFileSync(join(dir, "config.json"), "{ half");
    expect((await createStore(dir, crypt("a")).config()).printer).toBeNull();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ stationName: "Bar", printer: { name: 5 }, channel: "test" }));
    expect(await createStore(dir, crypt("a")).config()).toEqual({ stationName: "Bar", printer: null, language: null, channel: "test" });
  });

  it("keeps both of two changes made at once", async () => {
    const s = createStore(dir, crypt("a"));
    await Promise.all([s.saveConfig({ stationName: "Bar" }), s.saveConfig({ language: "en" })]);
    expect(await s.config()).toMatchObject({ stationName: "Bar", language: "en" });
  });
});
