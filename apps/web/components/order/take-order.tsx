"use client";

import { useEffect, useMemo, useState } from "react";
import {
  MAX_QUANTITY,
  formatMoney,
  lineAmount,
  parseQuantity,
  roundQuantity,
  sumQuantity,
  type PublicMenu,
} from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { choicesIn, type Choice } from "@/lib/take-order";
import { placeIn } from "@/lib/place";
import type { Order } from "@/lib/types";
import { usePrintPref } from "@/lib/print-pref";
import { useConfirm } from "@/components/confirm";
import { InlineField, InlineNote } from "@/components/order/inline-field";
import { PrintTick } from "@/components/print-tick";
import { Banner, Button, Input, Sheet, SheetGrabber } from "@/components/ui";

interface CartLine {
  choice: Choice;
  quantity: number;
  note: string | null;
}

/** A table, a parcel nobody has started, or one there is more for. */
export type OrderTarget = { table: { id: string; label: string } } | { parcel: Order | null };

function describe(target: OrderTarget): { title: string; inSentence: string; path: string } {
  if ("table" in target) {
    const inSentence = `table ${target.table.label}`;
    return { title: `Order for ${inSentence}`, inSentence, path: `tables/${target.table.id}/orders` };
  }
  if (!target.parcel) return { title: "New parcel", inSentence: "this parcel", path: "parcels" };
  const inSentence = placeIn(target.parcel);
  return { title: `Add to ${inSentence}`, inSentence, path: `parcels/${target.parcel.id}/rounds` };
}

/** An order taken by mouth, typed in by the owner. */
export function TakeOrder({
  business,
  target,
  onClose,
  onPlaced,
}: {
  business: { id: string; publicCode: string; currency: string };
  target: OrderTarget;
  onClose: () => void;
  /** `pay` when the money is to be taken straight away. */
  onPlaced: (order: Order, pay: boolean) => void;
}) {
  const confirm = useConfirm();
  const { title, inSentence, path } = describe(target);
  const newParcel = "parcel" in target && !target.parcel;
  const [customer, setCustomer] = useState({ customerName: "", customerPhone: "" });
  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Map<string, CartLine>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [printKot, setPrintKot] = usePrintPref("order-kot");
  // On a phone, opening the keyboard would hide the menu it is there to search.
  const [typing] = useState(() => window.matchMedia("(pointer: fine)").matches);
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
  const count = sumQuantity(lines);
  const total = lines.reduce((sum, l) => sum + lineAmount(l.choice.price, l.quantity), 0);

  function put(choice: Choice, to: (line: CartLine) => Partial<CartLine>) {
    setCart((prev) => {
      const next = new Map(prev);
      const line = prev.get(choice.key) ?? { choice, quantity: 0, note: null };
      const changed = { ...line, ...to(line) };
      if (changed.quantity > 0) next.set(choice.key, changed);
      else next.delete(choice.key);
      return next;
    });
  }
  const change = (choice: Choice, by: number) =>
    put(choice, (l) => ({ quantity: Math.min(roundQuantity(l.quantity + by), MAX_QUANTITY) }));

  /** Type a few letters, press Enter, type the next: no reaching for the mouse. */
  function addFirst() {
    const first = groups[0]?.choices[0];
    if (!query.trim() || !first) return;
    change(first, 1);
    setQuery("");
  }

  async function close() {
    if (placing) return;
    if (count > 0) {
      const ok = await confirm({
        title: "Discard this order?",
        body: `Nothing has been sent to the kitchen for ${inSentence} yet.`,
        confirmLabel: "Discard",
        cancelLabel: "Keep it",
      });
      if (!ok) return;
    }
    onClose();
  }

  async function place(pay = false) {
    if (placing || count === 0) return;
    setPlacing(true);
    setError(null);
    try {
      onPlaced(
        await api.post<Order>(`/businesses/${business.id}/${path}`, {
          ...(newParcel && customer),
          // Ids and quantities only. The server reads the prices itself.
          items: lines.map((l) => ({
            itemId: l.choice.itemId,
            variantId: l.choice.variantId,
            quantity: l.quantity,
            note: l.note,
          })),
          note,
          printKot,
        }),
        pay,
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
    <Sheet label={title} onClose={() => void close()} className="h-[92dvh] sm:h-[86dvh]">
      <SheetGrabber />
      <header className="border-b border-line px-5 pb-4 pt-3 sm:pt-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-[17px] font-semibold text-ink">{title}</h2>
          <Button size="sm" variant="ghost" onClick={() => void close()}>
            Close
          </Button>
        </div>
        <Input
          type="search"
          className="mt-3"
          aria-label="Search the menu"
          placeholder={typing ? "Search, then Enter to add" : "Search the menu"}
          autoFocus={typing}
          onKeyDown={(e) => {
            if (e.key === "Enter") addFirst();
          }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {newParcel && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Input
              aria-label="Customer name"
              placeholder="Name (optional)"
              maxLength={60}
              autoComplete="off"
              value={customer.customerName}
              onChange={(e) => setCustomer({ ...customer, customerName: e.target.value })}
            />
            <Input
              type="tel"
              aria-label="Customer phone"
              placeholder="Phone (optional)"
              maxLength={20}
              autoComplete="off"
              value={customer.customerPhone}
              onChange={(e) => setCustomer({ ...customer, customerPhone: e.target.value })}
            />
          </div>
        )}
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
                  const line = cart.get(c.key);
                  const quantity = line?.quantity ?? 0;
                  return (
                    <li key={c.key} className="border-b border-line py-2 last:border-b-0">
                      <div className="flex items-center gap-3">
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
                          <Step label={`One less ${full}`} onClick={() => change(c, quantity > 1 ? -1 : -quantity)}>
                            −
                          </Step>
                          <InlineField
                            label={`Quantity of ${full}`}
                            value={String(quantity)}
                            parse={parseQuantity}
                            onCommit={(n) => put(c, () => ({ quantity: n }))}
                            className="w-[52px] font-semibold"
                          />
                        </>
                      )}
                      <Step label={`Add ${full}`} onClick={() => change(c, 1)}>
                        +
                      </Step>
                      </div>
                      {line && (
                        <InlineNote
                          label={`note for ${full}`}
                          placeholder="+ Note"
                          note={line.note}
                          onSave={(n) => put(c, () => ({ note: n }))}
                        />
                      )}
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
              .map(
                (l) =>
                  `${l.quantity} × ${l.choice.name}${l.choice.size ? ` (${l.choice.size})` : ""}${l.note ? ` “${l.note}”` : ""}`,
              )
              .join(", ")}
          </p>
        )}
        {count > 0 && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4">
            <PrintTick label="Print KOT" checked={printKot} onChange={setPrintKot} />
            <span className="min-w-0 max-w-full">
              <InlineNote label="order note" placeholder="+ Note for the whole order" note={note} onSave={setNote} />
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="tnum text-[17px] font-semibold text-ink">
            {formatMoney(String(total), business.currency)}
          </span>
          <span className="flex flex-wrap justify-end gap-2">
          {newParcel && count > 0 && (
            <Button disabled={placing} onClick={() => void place(true)}>
              Place & take payment
            </Button>
          )}
          <Button variant="primary" loading={placing} disabled={count === 0} onClick={() => void place()}>
            {count === 0 ? "Place order" : `Place order · ${count} item${count === 1 ? "" : "s"}`}
          </Button>
          </span>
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
