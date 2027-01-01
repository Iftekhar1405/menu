import { canTransition } from "@menu/shared";
import { statusLabel } from "./board-actions";
import { isParcel, placeIn } from "./place";
import type { Order, OrderRound } from "./types";

export interface CancelQuestion {
  title: string;
  body: string;
  confirmLabel: string;
  /** Rounds that can go by themselves, when there is more than one to choose from. */
  choices: { id: string; label: string; detail: string }[];
  /** The one round the main button cancels. Null when it is everything not served. */
  round: string | null;
}

/**
 * What to ask when an order is to be cancelled.
 *
 * Served food is never cancelled: it has to be paid for. So an order with a
 * served round is not offered as a whole, only what the kitchen still has.
 */
export function cancelQuestion(order: Order): CancelQuestion {
  const rounds = order.rounds.filter((r) => r.items.length > 0).sort((a, b) => a.seq - b.seq);
  const live = rounds.filter((r) => canTransition(r.status, "cancelled"));
  const served = rounds.filter((r) => r.status === "completed");
  const stays =
    served.length === 0
      ? ""
      : served.length === 1
        ? ` Round ${served[0]!.seq} was already served and stays on the bill.`
        : ` Rounds ${listed(served)} were already served and stay on the bill.`;

  if (live.length === 1 && served.length > 0) {
    const [round] = live as [OrderRound];
    return {
      title: `Cancel round ${round.seq} of ${placeIn(order)}?`,
      body: `${dishes(round)}. The kitchen stops work on it.${stays} This cannot be undone.`,
      confirmLabel: `Cancel round ${round.seq}`,
      choices: [],
      round: round.id,
    };
  }

  const parcel = isParcel(order);
  const freed = parcel || served.length > 0 ? "" : " and the table is freed";
  const all = served.length > 0 ? "Cancel all unserved" : "Cancel order";
  const what = live.length > 1 ? `Cancel one round, or press ${all}: the` : "The";
  return {
    title: parcel ? `Cancel ${placeIn(order)}?` : `Cancel ${placeIn(order)}'s order?`,
    body: `${what} kitchen stops work on it${freed}.${stays} This cannot be undone.`,
    confirmLabel: all,
    choices:
      live.length > 1
        ? live.map((r) => ({
            id: r.id,
            label: `Cancel round ${r.seq}`,
            detail: `${dishes(r)} · ${statusLabel(r.status)}`,
          }))
        : [],
    round: null,
  };
}

const dishes = (r: OrderRound) => r.items.map((i) => `${i.quantity} × ${i.nameSnapshot}`).join(", ");
const listed = (rounds: OrderRound[]) =>
  `${rounds.slice(0, -1).map((r) => r.seq).join(", ")} and ${rounds.at(-1)!.seq}`;
