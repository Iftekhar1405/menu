"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api-client";
import { useSession } from "@/components/session";
import { useConfirm } from "@/components/confirm";
import { Banner, Button, Empty, Input } from "@/components/ui";
import { FormatPicker } from "@/components/printing/format-picker";
import { PairDialog } from "@/components/printing/pair-dialog";
import { machineLabel, type PrinterPc } from "@/lib/printing/machine-label";

/** Always the newest. next.config.mjs says where it really is. */
const DOWNLOAD_URL = "/download/kot-printer/supermenu-kot-printer-setup.exe";

const TONE = {
  ok: "bg-[#1E7F4F]",
  warn: "bg-[#C77700]",
  bad: "bg-[#B3261E]",
} as const;

export default function PrintingSettingsPage() {
  const { current, me } = useSession();
  const confirm = useConfirm();

  const [stations, setStations] = useState<PrinterPc[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Open for adding a PC, or for moving one. */
  const [pairing, setPairing] = useState<{ move: PrinterPc | null } | null>(null);
  const [now, setNow] = useState(() => new Date());

  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  /**
   * Station ids with a mutation in flight. Row-scoped, same pattern as
   * `/settings/staff`'s `busyIds` — revoking one machine must not freeze the
   * Rename button on every other row.
   */
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!current) return;
    setLoadError(null);
    try {
      setNow(new Date());
      setStations(await api.get<PrinterPc[]>(`/businesses/${current.id}/stations`));
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.message : "We couldn't load your printer PCs just now.",
      );
    }
  }, [current]);

  // "Online" is only worth reading if it is true now.
  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 15_000);
    return () => clearInterval(poll);
  }, [load]);

  const paired = useCallback(() => void load(), [load]);

  function markBusy(id: string) {
    setBusyIds((prev) => new Set(prev).add(id));
  }

  /** Cleared in `finally`, success or failure alike — see staff page for why. */
  function clearBusy(id: string) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  function startRename(station: PrinterPc) {
    setRenaming(station.id);
    setDraft(station.name);
  }

  async function saveRename(id: string) {
    if (!current || busyIds.has(id)) return;
    const name = draft.trim();
    if (!name) return;
    markBusy(id);
    setError(null);
    try {
      await api.patch(`/businesses/${current.id}/stations/${id}`, { name });
      setRenaming(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      clearBusy(id);
    }
  }

  async function printBillsOn(station: PrinterPc) {
    if (!current || busyIds.has(station.id)) return;
    markBusy(station.id);
    setError(null);
    try {
      await api.put(`/businesses/${current.id}/stations/${station.id}/bills`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      clearBusy(station.id);
    }
  }

  async function revoke(station: PrinterPc) {
    if (!current || busyIds.has(station.id)) return;
    // Revoking is how a lost or stolen machine stops printing, so it is
    // worth one deliberate confirmation.
    const ok = await confirm({
      title: `Remove ${station.name}?`,
      body: "Kitchen tickets stop printing on that PC straight away. To use it again you will need a new code.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    markBusy(station.id);
    setError(null);
    try {
      await api.del(`/businesses/${current.id}/stations/${station.id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not remove that PC. Try again.");
    } finally {
      clearBusy(station.id);
    }
  }

  if (!current) return null;

  return (
    <div className="mx-auto max-w-2xl px-5 py-8 sm:px-6 sm:py-10 lg:px-10 lg:py-12">
      <header className="mb-6 sm:mb-8">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
          Printing
        </h1>
        <p className="mt-1 text-[14.5px] text-muted">
          Every order you accept prints as a kitchen ticket on the PCs listed here. Bills print on
          one of them.
        </p>
      </header>

      {error && (
        <div className="mb-6">
          <Banner>{error}</Banner>
        </div>
      )}

      <section className="mb-8 rounded-2xl border border-line bg-surface p-5">
        <ol className="list-decimal space-y-2 pl-5 text-[14.5px] text-ink marker:text-faint">
          <li>
            <a href={DOWNLOAD_URL} className="font-medium underline underline-offset-2">
              Download our Windows app
            </a>{" "}
            on the PC your kitchen printer is connected to.
          </li>
          <li>Install it. It works on Windows 10 and 11, and needs no administrator password.</li>
          <li>Press Add a printer PC, and type the code into the app.</li>
        </ol>
        <p className="mt-3 text-[13.5px] text-muted">
          Someone must be signed in to Windows on that PC for tickets to print.
        </p>
        <Button variant="primary" className="mt-4" onClick={() => setPairing({ move: null })}>
          Add a printer PC
        </Button>
      </section>

      <section>
        {stations === null ? (
          loadError ? (
            <Banner>
              {loadError}{" "}
              <Button size="sm" variant="ghost" className="ml-1" onClick={() => void load()}>
                Try again
              </Button>
            </Banner>
          ) : (
            <p className="text-[14px] text-faint">Loading…</p>
          )
        ) : stations.length === 0 ? (
          <Empty
            title="No printer PCs yet"
            body="You don't need one. Orders are on the board either way."
          />
        ) : (
          <ul className="space-y-3">
            {stations.map((station) => {
              const busy = busyIds.has(station.id);
              const label = machineLabel(station, now);
              const printer = station.outputs.find((o) => o.job === "kitchen");
              return (
                <li
                  key={station.id}
                  data-testid={`station-${station.id}`}
                  className={
                    "rounded-2xl border border-line bg-surface p-4" +
                    (busy ? " pointer-events-none opacity-60" : "")
                  }
                >
                  <header className="flex items-baseline justify-between gap-3">
                    {renaming === station.id ? (
                      <span className="flex flex-1 items-center gap-2">
                        <Input
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          maxLength={40}
                          autoFocus
                        />
                        <Button size="sm" variant="primary" onClick={() => void saveRename(station.id)}>
                          Save
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <h2 className="font-display text-[16px] font-semibold text-ink">
                        {station.name}
                      </h2>
                    )}
                  </header>

                  <p
                    className="mt-2 flex items-center gap-2 text-[14px] text-ink"
                    data-testid={`state-${station.id}`}
                  >
                    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${TONE[label.tone]}`} />
                    {label.text}
                  </p>
                  <p className="mt-1 text-[13px] text-muted">
                    {[
                      printer && `${printer.deviceLabel} · ${printer.paperWidth}mm`,
                      station.appVersion && `App ${station.appVersion}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>

                  {/* With one PC there is nothing to choose. */}
                  {stations.length > 1 && (
                    <label className="mt-2 flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[14px] text-ink">
                      <input
                        type="radio"
                        name="prints-bills"
                        className="size-4 accent-[var(--accent)]"
                        checked={station.printsBills}
                        onChange={() => void printBillsOn(station)}
                      />
                      Print bills here
                    </label>
                  )}

                  {renaming !== station.id && (
                    <footer className="mt-3 flex flex-wrap justify-end gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => startRename(station)}>
                        Rename
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setPairing({ move: station })}>
                        Move to another PC
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void revoke(station)}>
                        Remove
                      </Button>
                    </footer>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* The layout is the owner's to choose, and the API holds to that. */}
      {me?.role !== "kitchen" && (
        <FormatPicker
          paperWidth={
            (stations?.find((s) => s.printsBills) ?? stations?.[0])?.outputs.find((o) => o.job === "kitchen")
              ?.paperWidth === 58
              ? 58
              : 80
          }
        />
      )}

      {pairing && (
        <PairDialog
          businessId={current.id}
          move={pairing.move}
          onClose={() => setPairing(null)}
          onPaired={paired}
        />
      )}
    </div>
  );
}
