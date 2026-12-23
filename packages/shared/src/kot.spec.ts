import { describe, expect, it } from "vitest";
import { applyVoids, printableTicket, type KotContents, type KotLine } from "./kot";

const line = (quantity: number, name: string, variant: string | null = null): KotLine => ({
  quantity,
  name,
  variant,
});
const contents = (items: KotLine[]): KotContents => ({
  token: 14,
  tableLabel: "7",
  kotNumber: 31,
  seq: 1,
  isRunning: false,
  note: null,
  at: "2026-12-23T15:12:00.000Z",
  items,
});

describe("printableTicket", () => {
  const kot = contents([line(2, "Dum Biryani")]);

  it.each(["round.accepted", "round.preparing", "round.ready"])("prints a KOT off %s", (kind) => {
    expect(printableTicket({ kind, data: { seq: 1, kot } })).toEqual({ type: "kot", contents: kot });
  });

  it.each(["round.items_cancelled", "round.cancelled"])("prints a void off %s", (kind) => {
    expect(printableTicket({ kind, data: { void: kot } })).toEqual({ type: "void", contents: kot });
  });

  it.each([
    ["nothing", null],
    ["an empty payload", {}],
    ["an event from before tickets were frozen", { seq: 1, kotNumber: 31 }],
    ["a malformed ticket", { kot: { token: "14" } }],
    ["a ticket with no lines", { kot: contents([]) }],
  ])("prints nothing for %s", (_name, data) => {
    expect(printableTicket({ kind: "round.accepted", data })).toBeNull();
  });
});

describe("applyVoids", () => {
  const run = (items: KotLine[], ...voids: KotLine[][]) =>
    applyVoids(contents(items), voids.map(contents));

  it("leaves the rest of a line that was partly cancelled", () => {
    expect(run([line(3, "Naan")], [line(1, "Naan")])).toEqual({
      remaining: [line(2, "Naan")],
      cancelled: [line(1, "Naan")],
    });
  });

  it("takes one unit from one of two identical lines", () => {
    expect(run([line(1, "Naan"), line(1, "Naan")], [line(1, "Naan")]).remaining).toEqual([
      line(1, "Naan"),
    ]);
  });

  it("never takes a cancelled half plate off the full one", () => {
    const items = [line(1, "Biryani", "Full"), line(1, "Biryani", "Half")];
    expect(run(items, [line(1, "Biryani", "Half")]).remaining).toEqual([line(1, "Biryani", "Full")]);
  });

  it("never goes below nothing", () => {
    expect(run([line(1, "Naan")], [line(5, "Naan")]).remaining).toEqual([]);
  });

  it("adds up several cancellations", () => {
    const out = run([line(3, "Naan"), line(1, "Dal")], [line(1, "Naan")], [line(1, "Naan"), line(1, "Dal")]);
    expect(out.remaining).toEqual([line(1, "Naan")]);
    expect(out.cancelled).toEqual([line(2, "Naan"), line(1, "Dal")]);
  });
});
