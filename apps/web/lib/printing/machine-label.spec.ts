import { describe, expect, it } from "vitest";
import { formatCode, machineLabel, timeLeft, type PrinterPc } from "./machine-label";

const now = new Date("2026-12-23T14:00:00.000Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
const pc = (over: Partial<PrinterPc> = {}): PrinterPc => ({
  id: "1", name: "Kitchen PC", platform: "windows", appVersion: "0.1.0", pendingVersion: null,
  lastSeenAt: ago(20), printerState: "ready", printerError: null, printsBills: false,
  outputs: [{ job: "kitchen", deviceLabel: "EPSON", paperWidth: 80 }], ...over,
});

describe("how a printer PC is doing", () => {
  it.each<[string, Partial<PrinterPc>, string, string]>([
    ["has no printer yet, however long ago it was seen", { outputs: [], lastSeenAt: ago(9_000) }, "warn", "Finish setting up on the PC"],
    ["is well", {}, "ok", "Online"],
    ["was seen just inside two minutes", { lastSeenAt: ago(119) }, "ok", "Online"],
    ["has gone quiet, whatever its printer said last", { lastSeenAt: ago(300), printerState: "not-responding" }, "bad", "Offline · last seen 5 min ago"],
    ["was last on yesterday", { lastSeenAt: ago(26 * 3600) }, "bad", "Offline · last seen 1 day ago"],
    ["was last on this morning", { lastSeenAt: ago(5 * 3600) }, "bad", "Offline · last seen 5 hours ago"],
    ["has never asked for work", { lastSeenAt: null }, "bad", "Offline"],
    ["has a dead printer", { printerState: "not-responding" }, "bad", "Printer not responding"],
    ["has a dead printer and knows why", { printerState: "not-responding", printerError: "Out of paper" }, "bad", "Printer not responding: Out of paper"],
    ["has an update waiting", { pendingVersion: "0.2.0" }, "ok", "Online · update pending"],
    ["would update, but its printer matters more", { pendingVersion: "0.2.0", printerState: "not-responding" }, "bad", "Printer not responding"],
  ])("%s", (_, over, tone, text) => expect(machineLabel(pc(over), now)).toEqual({ tone, text }));

  it("does not say the same thing twice", () => {
    expect(machineLabel(pc({ printerState: "not-responding", printerError: "The printer is not responding" }), now).text)
      .toBe("Printer not responding");
  });
});

it("shows a code in two halves", () => expect(formatCode("ABCD2345")).toBe("ABCD-2345"));

it("counts down, and ends", () => {
  const at = (s: number) => timeLeft(new Date(now.getTime() + s * 1000).toISOString(), now);
  expect(at(600)).toBe("10:00");
  expect(at(61)).toBe("1:01");
  expect(at(0)).toBeNull();
  expect(at(-5)).toBeNull();
});
