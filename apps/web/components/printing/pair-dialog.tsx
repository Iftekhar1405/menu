"use client";

import { useEffect, useState } from "react";
import type { PrinterCode } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { Banner, Button, Field, Input, Sheet, SheetGrabber } from "@/components/ui";
import { formatCode, timeLeft } from "@/lib/printing/machine-label";

/**
 * Hands over a code, and waits for it to be typed into the app.
 *
 * It notices by itself: the owner is usually standing at the other PC by
 * then, and coming back to a dialog that knows is how they learn it worked.
 */
export function PairDialog({
  businessId,
  move,
  onClose,
  onPaired,
}: {
  businessId: string;
  /** Set to move this machine to another PC; null to add one. */
  move: { id: string; name: string } | null;
  onClose: () => void;
  onPaired: () => void;
}) {
  const [name, setName] = useState(move?.name ?? "Kitchen PC");
  const [code, setCode] = useState<PrinterCode | null>(null);
  const [paired, setPaired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const left = code ? timeLeft(code.expiresAt, now) : null;

  async function make() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setCode(
        await api.post<PrinterCode>(
          `/businesses/${businessId}/printer-codes`,
          move ? { stationId: move.id } : { name: name.trim() },
        ),
      );
      setNow(new Date());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not make a code. Try again.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!code || paired) return;
    let live = true;
    const tick = setInterval(() => setNow(new Date()), 1000);
    const poll = setInterval(() => {
      api
        .get<{ used: boolean }>(`/businesses/${businessId}/printer-codes/${code.id}`)
        .then(({ used }) => {
          if (!live || !used) return;
          setPaired(true);
          onPaired();
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      live = false;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [businessId, code, paired, onPaired]);

  return (
    <Sheet label={move ? `Move ${move.name} to another PC` : "Add a printer PC"} onClose={onClose}>
      <SheetGrabber />
      <div className="space-y-5 p-5 sm:p-6">
        <h2 className="font-display text-[19px] font-semibold text-ink">
          {move ? `Move ${move.name} to another PC` : "Add a printer PC"}
        </h2>
        {error && <Banner>{error}</Banner>}

        {paired ? (
          <div role="status" className="space-y-1">
            <p className="text-[16px] font-medium text-ink">{name.trim()} is connected</p>
            <p className="text-[14px] text-muted">
              Now choose the printer in the app on that PC, and press Test print.
            </p>
          </div>
        ) : code ? (
          <div className="space-y-3">
            <p className="text-[14px] text-muted">Type this into the app on the shop PC:</p>
            <p
              data-testid="pairing-code"
              className={
                "tnum select-all rounded-2xl border border-line bg-raised py-5 text-center font-mono text-[34px] font-semibold tracking-[0.08em] sm:text-[40px] " +
                (left ? "text-ink" : "text-faint line-through")
              }
            >
              {formatCode(code.code)}
            </p>
            <p className="text-[13.5px] text-muted">
              {left ? (
                <>
                  Works once. Expires in <span className="tnum">{left}</span>.
                </>
              ) : (
                "This code has expired."
              )}
            </p>
          </div>
        ) : move ? (
          <p className="text-[14.5px] text-muted">
            The old PC stops printing as soon as the new one is connected. Tickets that have not
            printed yet come along.
          </p>
        ) : (
          <Field label="Name" hint="So you can tell your machines apart.">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
          </Field>
        )}

        <div className="flex justify-end gap-2">
          <Button variant={paired ? "primary" : "ghost"} onClick={onClose}>
            {paired ? "Done" : "Close"}
          </Button>
          {!paired && (!code || !left) && (
            <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void make()}>
              {code ? "Get a new code" : "Get a code"}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
