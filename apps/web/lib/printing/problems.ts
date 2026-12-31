import { placeName, type PrintProblem } from "@menu/shared";

const names = (all: string[]) =>
  all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;

export function problemText(p: PrintProblem): string {
  const kind = { kot: "KOT", void: "Cancellation for KOT", bill: "Bill" }[p.type];
  const what = `${kind} ${p.kotNumber}`;
  const where = names(p.machines.map((m) => m.name));
  const how = p.machines.every((m) => m.asked)
    ? `sent again, waiting for ${where}`
    : `not printed on ${where}`;
  return `${what} · ${placeName(p.tableLabel)} · ${how}`;
}

/** What the machines themselves said, if they said anything. */
export function problemReason(p: PrintProblem): string | null {
  const said = new Set(p.machines.flatMap((m) => (m.error ? [m.error] : [])));
  return said.size > 0 ? [...said].join(" · ") : null;
}

/** A round has one KOT. Its cancellations are listed apart, above the board. */
export function problemForRound(problems: PrintProblem[], roundId: string): PrintProblem | null {
  return problems.find((p) => p.type === "kot" && p.roundId === roundId) ?? null;
}
