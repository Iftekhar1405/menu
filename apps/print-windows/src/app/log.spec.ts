import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createLog } from "./log";

it("keeps five files of the size it was given, the newest first", () => {
  const dir = mkdtempSync(join(tmpdir(), "print-log-"));
  try {
    const log = createLog(join(dir, "logs"), { bytes: 200, files: 5 });
    for (let n = 1; n <= 100; n++) log(`line ${n}`);
    const files = readdirSync(join(dir, "logs")).sort();
    expect(files).toEqual(["app.1.log", "app.2.log", "app.3.log", "app.4.log", "app.log"]);
    expect(readFileSync(join(dir, "logs", "app.log"), "utf8")).toMatch(/line 100\n$/);
    for (const f of files) expect(readFileSync(join(dir, "logs", f)).length).toBeLessThanOrEqual(250);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("costs no ticket when it cannot write", () => {
  expect(() => createLog("Z:\\nowhere\\at all")("line")).not.toThrow();
});
