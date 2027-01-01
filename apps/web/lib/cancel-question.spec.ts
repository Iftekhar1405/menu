import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@menu/shared";
import { cancelQuestion } from "./cancel-question";
import type { Order } from "./types";

const order = (statuses: OrderStatus[], kind: "table" | "parcel" = "table"): Order => ({
  id: "o", status: "accepted", dailyNumber: 3, placedAt: "", isRunning: false, items: [],
  table: { id: "t", label: "A1", kind },
  rounds: statuses.map((status, i) => ({
    id: `r${i + 1}`, seq: i + 1, kotNumber: i + 1, status, placedAt: "",
    items: [{ id: `l${i}`, nameSnapshot: "Coffee", variantSnapshot: null, unitPrice: "20", quantity: 2 }],
  })),
});

describe("cancelQuestion", () => {
  it("asks about the order alone when it is one round", () => {
    expect(cancelQuestion(order(["accepted"]))).toMatchObject({
      title: "Cancel table A1's order?", confirmLabel: "Cancel order", choices: [], round: null,
    });
  });

  it("offers each unserved round as well as the order", () => {
    const q = cancelQuestion(order(["preparing", "cancelled", "accepted"]));
    expect(q).toMatchObject({ confirmLabel: "Cancel order", round: null });
    expect(q.choices).toEqual([
      { id: "r1", label: "Cancel round 1", detail: "2 × Coffee · Being made" },
      { id: "r3", label: "Cancel round 3", detail: "2 × Coffee · Accepted" },
    ]);
    expect(q.body).toContain("the table is freed");
  });

  it("names the one round left when the rest were served", () => {
    const q = cancelQuestion(order(["completed", "preparing"]));
    expect(q).toMatchObject({ title: "Cancel round 2 of table A1?", confirmLabel: "Cancel round 2", round: "r2", choices: [] });
    expect(q.body).toContain("Round 1 was already served and stays on the bill.");
    expect(q.body).not.toContain("freed");
  });

  it("never says a served round is cancelled with the others", () => {
    const q = cancelQuestion(order(["completed", "completed", "ready", "placed"]));
    expect(q).toMatchObject({ confirmLabel: "Cancel all unserved", round: null });
    expect(q.choices.map((c) => c.id)).toEqual(["r3", "r4"]);
    expect(q.body).toContain("Rounds 1 and 2 were already served and stay on the bill.");
    expect(q.body).not.toContain("freed");
  });

  it("does not speak of a table for a parcel", () => {
    expect(cancelQuestion(order(["accepted"], "parcel")).body).not.toContain("table");
  });
});
