"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_QUANTITY,
  QUANTITY_STEP,
  formatMoney,
  lineAmount,
  parsePrice,
  parseQuantity,
  roundQuantity,
} from "@menu/shared";
import { InlineField, InlineNote } from "@/components/order/inline-field";
import type { OrderDesk } from "@/components/order/use-order-desk";
import type { Order, OrderLine } from "@/lib/types";
import { cx } from "@/components/ui";

/** Taps on + and − are gathered for this long, then saved as one change. */
const GATHER_MS = 450;

/** A round's dishes. With a desk they are changed where they stand; without, only read. */
export function OrderLines({
  order,
  items,
  currency,
  desk,
  struck = false,
}: {
  order: Order;
  items: OrderLine[];
  currency: string;
  desk: OrderDesk | null;
  struck?: boolean;
}) {
  return (
    <ul className="divide-y divide-line">
      {items.map((item) =>
        desk ? (
          <EditableLine key={item.id} order={order} item={item} currency={currency} desk={desk} />
        ) : (
          <li key={item.id} className={cx("py-1 text-[14px]", struck && "text-muted line-through")}>
            <span className="flex items-baseline gap-2">
              <span className="tnum shrink-0 font-semibold">{item.quantity}×</span>
              <Name item={item} />
            </span>
            {item.note && <span className="block pl-6 text-[13px] font-medium">“{item.note}”</span>}
          </li>
        ),
      )}
    </ul>
  );
}

function Name({ item }: { item: OrderLine }) {
  return (
    <span className="min-w-0 flex-1 break-words">
      {item.nameSnapshot}
      {item.variantSnapshot && <span className="text-muted"> · {item.variantSnapshot}</span>}
    </span>
  );
}

function EditableLine({
  order,
  item,
  currency,
  desk,
}: {
  order: Order;
  item: OrderLine;
  currency: string;
  desk: OrderDesk;
}) {
  const full = item.variantSnapshot ? `${item.nameSnapshot}, ${item.variantSnapshot}` : item.nameSnapshot;
  const price = item.unitPrice ?? "0";

  // What the taps add up to, shown at once and until the server has it.
  const [tapped, setTapped] = useState<number | null>(null);
  const unsaved = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quantity = tapped ?? item.quantity;

  const { editItem, holdUntil } = desk;
  const save = useCallback(async () => {
    clearTimeout(timer.current);
    const next = unsaved.current;
    if (next === null) return;
    unsaved.current = null;
    await editItem(order, item, { quantity: next });
    if (unsaved.current === null) setTapped(null);
  }, [editItem, order, item]);

  // Closing the table or printing the bill waits for this first, and so does
  // the line itself on its way off the screen.
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    const release = holdUntil(() => latest.current());
    return () => {
      release();
      void latest.current();
    };
  }, [holdUntil]);

  function set(next: number) {
    if (next <= 0 || next > MAX_QUANTITY) return;
    setTapped(next);
    unsaved.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void latest.current(), GATHER_MS);
  }
  const fewer = roundQuantity(quantity - QUANTITY_STEP);
  const more = roundQuantity(quantity + QUANTITY_STEP);

  return (
    <li className="py-2.5" aria-label={full}>
      <div className="flex items-start gap-2 text-[14.5px] text-ink">
        <span className="min-w-0 flex-1 pt-1.5 font-medium">
          <Name item={item} />
        </span>
        <span className="tnum shrink-0 pt-1.5 font-semibold">
          {formatMoney(String(lineAmount(price, quantity)), currency)}
        </span>
        <button
          type="button"
          aria-label={`Remove ${full}`}
          title="Remove"
          onClick={() => void desk.removeItem(order, item)}
          className="spring -mr-1.5 flex size-9 shrink-0 items-center justify-center rounded-lg text-[20px] leading-none text-[#B3261E] hover:bg-[rgba(179,38,30,0.1)] dark:text-[#F87171] dark:hover:bg-[rgba(248,113,113,0.12)]"
        >
          ×
        </button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex items-center gap-1">
          <Step label={`Less ${full}`} disabled={fewer <= 0} onClick={() => set(fewer)}>−</Step>
          <InlineField
            label={`Quantity of ${full}`}
            value={String(quantity)}
            parse={parseQuantity}
            onCommit={(n) => {
              set(n);
              void latest.current();
            }}
            className="w-[52px]"
          />
          <Step label={`More ${full}`} disabled={more > MAX_QUANTITY} onClick={() => set(more)}>+</Step>
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-muted">
          ×
          <InlineField
            label={`Price of ${full}`}
            value={trimmed(price)}
            parse={parsePrice}
            onCommit={(unitPrice) => void desk.editItem(order, item, { unitPrice })}
            prefix={symbol(currency)}
            className="w-[88px]"
          />
        </span>
        <span className="min-w-0 basis-full sm:basis-auto">
          <InlineNote
            label={`note for ${full}`}
            placeholder="+ Note"
            note={item.note ?? null}
            onSave={(note) => void desk.editItem(order, item, { note })}
          />
        </span>
      </div>
    </li>
  );
}

export function Step({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="spring flex size-10 shrink-0 items-center justify-center rounded-full border border-line text-[18px] text-ink hover:border-[var(--accent)] disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  );
}

/** "60", not "60.00", which is what somebody would type. */
const trimmed = (price: string) => String(Number(price));

function symbol(currency: string): string {
  const parts = new Intl.NumberFormat("en-IN", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0);
  return parts.find((p) => p.type === "currency")?.value.slice(0, 1) ?? "";
}
