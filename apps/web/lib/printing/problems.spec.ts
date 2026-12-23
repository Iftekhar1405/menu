import { describe, expect, it } from "vitest";
import type { PrintProblem } from "@menu/shared";
import { problemForRound, problemReason, problemText } from "./problems";

const pc = (name: string, over: object = {}) => ({ id: name, name, error: null, asked: false, ...over });
const p = (over: Partial<PrintProblem> = {}): PrintProblem => ({
  eventId: "1", type: "kot", at: "2026-12-23T12:00:00Z", orderId: "o", roundId: "r1",
  tableLabel: "T4", token: 3, kotNumber: 12, machines: [pc("Kitchen PC")], ...over,
});

describe("what the board says about a ticket that did not print", () => {
  it.each<[string, Partial<PrintProblem>, string]>([
    ["a KOT", {}, "KOT 12 · Table T4 · not printed on Kitchen PC"],
    ["a cancellation", { type: "void" }, "Cancellation for KOT 12 · Table T4 · not printed on Kitchen PC"],
    ["two machines", { machines: [pc("Kitchen PC"), pc("Bar PC")] }, "KOT 12 · Table T4 · not printed on Kitchen PC and Bar PC"],
    ["three machines", { machines: [pc("A"), pc("B"), pc("C")] }, "KOT 12 · Table T4 · not printed on A, B and C"],
    ["one asked for again", { machines: [pc("Kitchen PC", { asked: true })] }, "KOT 12 · Table T4 · sent again, waiting for Kitchen PC"],
    ["one asked for on only one of two", { machines: [pc("Kitchen PC", { asked: true }), pc("Bar PC")] }, "KOT 12 · Table T4 · not printed on Kitchen PC and Bar PC"],
  ])("%s", (_, over, text) => expect(problemText(p(over))).toBe(text));

  it("gives each reason once, and none when there is none", () => {
    expect(problemReason(p())).toBeNull();
    expect(problemReason(p({ machines: [pc("A", { error: "Off" }), pc("B", { error: "Off" }), pc("C")] }))).toBe("Off");
  });
});

it("finds a round's KOT, not its cancellation", () => {
  const list = [p({ eventId: "2", type: "void" }), p({ eventId: "3" }), p({ eventId: "4", roundId: "r2" })];
  expect(problemForRound(list, "r1")?.eventId).toBe("3");
  expect(problemForRound(list, "r9")).toBeNull();
});
