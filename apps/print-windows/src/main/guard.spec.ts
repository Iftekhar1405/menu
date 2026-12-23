import { fork } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const app = fileURLToPath(new URL("./guard.testapp.ts", import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "print-guard-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

/** Runs an app with a guard until it ends, then says whether it was opened again. */
async function reopened(ending: "crash" | "goodbye", ranEnough: boolean) {
  const mark = join(dir, "reopened");
  const p = fork(app, [ending, ranEnough ? "100" : "60000", mark], { execArgv: ["--import", "tsx"] });
  await new Promise((r) => p.once("exit", r));
  for (let n = 0; n < 40 && !existsSync(mark); n++) await sleep(100);
  return existsSync(mark);
}

describe("the guard", { timeout: 20_000 }, () => {
  it.each([
    ["opens the app again after a crash", "crash", true, true],
    ["leaves it closed when it said goodbye", "goodbye", true, false],
    ["leaves it closed when it crashed as soon as it opened", "crash", false, false],
  ] as const)("%s", async (_, ending, ranEnough, again) => {
    expect(await reopened(ending, ranEnough)).toBe(again);
  });
});
