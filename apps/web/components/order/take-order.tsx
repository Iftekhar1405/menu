"use client";

import { useEffect, useMemo, useState } from "react";
import { formatMoney, type PublicMenu } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { choicesIn, type Choice } from "@/lib/take-order";
import { useConfirm } from "@/components/confirm";
import { Banner, Button, Input, Sheet, SheetGrabber } from "@/components/ui";

/** An order taken by mouth, typed in against a table by the owner. */
export function TakeOrder({
  business,
  table,
  onClose,
  onPlaced,
}: {
  business: { id: string; publicCode: string; currency: string };
  table: { id: string; label: string };
  onClose: () => void;
  onPlaced: (order: { dailyNumber: number }) => void;
}) {
  const confirm = useConfirm();
  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Map<string, { choice: Choice; quantity: number }>>(new Map());
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // The diner's menu: what is hidden or sold out cannot be ordered here either.
    api
      .get<PublicMenu>(`/public/menus/${business.publicCode}`)
      .then((m) => live && setMenu(m))
      .catch(() => live && setError("Could not load the menu. Close this and try again."));
    return () => {
      live = false;
    };
  }, [business.publicCode]);

  const groups = useMemo(() => (menu ? choicesIn(menu, query) : []), [menu, query]);
  const lines = [...cart.values()];
  const count = lines.reduce((n, l) => n + l.quantity, 0);
  const total = lines.reduce((sum, l) => sum + Number(l.choice.price) * l.quantity, 0);

  function change(choice: Choice, by: number) {
    setCart((prev) => {
      const next = new Map(prev);
      const quantity = Math.min((prev.get(choice.key)?.quantity ?? 0) + by, 99);
      if (quantity > 0) next.set(choice.key, { choice, quantity });
      else next.delete(choice.key);
      return next;
    });
  }

  async function close() {
    if (placing) return;
    if (count > 0) {
      const ok = await confirm({
        title: "Discard this order?",
        body: `Nothing has been sent to the kitchen for table ${table.label} yet.`,
        confirmLabel: "Discard",
        cancelLabel: "Keep it",
      });
      if (!ok) return;
    }
    onClose();
  }

  async function place() {
    if (placing || count === 0) return;
    setPlacing(true);
    setError(null);
    try {
      onPlaced(
        await api.post<{ dailyNumber: number }>(`/businesses/${business.id}/tables/${table.id}/orders`, {
          // Ids and quantities only. The server reads the prices itself.
          items: lines.map((l) => ({
            itemId: l.choice.itemId,
            variantId: l.choice.variantId,
            quantity: l.quantity,
          })),
        }),
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "We could not reach the server. Check the Orders page before you try again.",
      );
      setPlacing(false);
    }
  }

  return (
    <Sheet label={`Order for table ${table.label}`} onClose={() => void close()} className="h-[92dvh] sm:h-[86dvh]">
      <SheetGrabber />
      <header className="border-b border-line px-5 pb-4 pt-3 sm:pt-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-[17px] font-semibold text-ink">Order for table {table.label}</h2>
          <Button size="sm" variant="ghost" onClick={() => void close()}>
            Close
          </Button>
        </div>
        <Input
          type="search"
          className="mt-3"
          aria-label="Search the menu"
          placeholder="Search the menu"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {!menu ? (
          !error && <p className="text-[14px] text-faint">Loading…</p>
        ) : groups.length === 0 ? (
          <p className="py-8 text-center text-[14px] text-muted">
            {query.trim() ? `Nothing on the menu matches "${query.trim()}".` : "Your menu has no dishes to order yet."}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.id} className="mb-5">
              <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">{g.name}</h3>
              <ul>
                {g.choices.map((c) => {
                  const full = c.size ? `${c.name}, ${c.size}` : c.name;
                  const quantity = cart.get(c.key)?.quantity ?? 0;
                  return (
                    <li key={c.key} className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14.5px] text-ink">
                          {c.name}
                          {c.size && <span className="text-muted"> · {c.size}</span>}
                        </span>
                        <span className="tnum block text-[13px] text-muted">
                          {formatMoney(c.price, business.currency)}
                        </span>
                      </span>
                      {quantity > 0 && (
                        <>
                          <Step label={`One less ${full}`} onClick={() => change(c, -1)}>
                            −
                          </Step>
                          <span className="tnum w-6 text-center text-[15px] font-semibold text-ink">{quantity}</span>
                        </>
                      )}
                      <Step label={`Add ${full}`} onClick={() => change(c, 1)}>
                        +
                      </Step>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>

      <footer className="border-t border-line px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3">
        {error && (
          <div className="mb-3">
            <Banner>{error}</Banner>
          </div>
        )}
        {count > 0 && (
          <p className="mb-2 max-h-[4.5rem] overflow-y-auto text-[13px] text-muted" aria-label="In this order">
            {lines
              .map((l) => `${l.quantity} × ${l.choice.name}${l.choice.size ? ` (${l.choice.size})` : ""}`)
              .join(", ")}
          </p>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="tnum text-[17px] font-semibold text-ink">
            {formatMoney(String(total), business.currency)}
          </span>
          <Button variant="primary" loading={placing} disabled={count === 0} onClick={() => void place()}>
            {count === 0 ? "Place order" : `Place order · ${count} item${count === 1 ? "" : "s"}`}
          </Button>
        </div>
      </footer>
    </Sheet>
  );
}

function Step({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="spring flex size-11 shrink-0 items-center justify-center rounded-full border border-line text-[18px] text-ink hover:border-[var(--accent)]"
    >
      {children}
    </button>
  );
}
