"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

/** One Bill button, and what to do with the bill behind it. Opens upwards: it lives in a footer. */
export function BillMenu({
  loading,
  disabled,
  onBill,
  onBillAndClose,
  onPdf,
}: {
  loading: boolean;
  disabled: boolean;
  onBill: () => void;
  onBillAndClose: () => void;
  onPdf: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === "Escape") {
      // Only the menu goes, not the window it is in.
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    }
  }

  const choices = [
    { label: "Bill", run: onBill },
    { label: "Bill and close", run: onBillAndClose },
    { label: "Save as PDF", run: onPdf },
  ];

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <Button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        loading={loading}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        Bill
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 7.5 6 4l3.5 3.5" />
        </svg>
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Bill"
          className="animate-fade-in absolute bottom-full left-0 z-10 mb-2 w-44 rounded-xl border border-line bg-surface p-1 shadow-lift"
        >
          {choices.map(({ label, run }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                run();
              }}
              className="flex h-11 w-full items-center rounded-lg px-3 text-left text-[15px] text-ink hover:bg-raised focus-visible:bg-raised"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
