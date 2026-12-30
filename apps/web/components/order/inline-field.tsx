"use client";

import { useState } from "react";
import { cx } from "@/components/ui";

/**
 * A value that is its own editor. Tap, type, and it saves on Enter or on
 * leaving. Something that cannot be taken goes back to what it was.
 */
export function InlineField({
  label,
  value,
  parse,
  onCommit,
  className,
  prefix,
}: {
  label: string;
  value: string;
  parse: (text: string) => number | null;
  onCommit: (value: number) => void;
  className?: string;
  prefix?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  function finish() {
    if (draft === null) return;
    const next = parse(draft);
    if (next !== null && next !== Number(value)) onCommit(next);
    setDraft(null);
  }

  return (
    <span className="relative inline-flex items-center">
      {prefix && (
        <span aria-hidden="true" className="pointer-events-none absolute left-2 text-[14px] text-faint">
          {prefix}
        </span>
      )}
      <input
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        value={draft ?? value}
        onFocus={(e) => {
          setDraft(value);
          e.target.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            // Undoes the typing; the sheet underneath stays open.
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            setDraft(null);
            const field = e.currentTarget;
            requestAnimationFrame(() => field.blur());
          }
        }}
        className={cx(
          "tnum h-10 rounded-lg border bg-surface text-[16px] text-ink focus:border-[var(--accent)] sm:text-[14.5px]",
          draft !== null && parse(draft) === null ? "border-[#B3261E]" : "border-line",
          prefix ? "pl-6 pr-2" : "px-1 text-center",
          className,
        )}
      />
    </span>
  );
}

/** A note, shown as text until tapped. */
export function InlineNote({
  label,
  placeholder,
  note,
  onSave,
}: {
  label: string;
  placeholder: string;
  note: string | null;
  onSave: (note: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft === null) {
    return (
      <button
        type="button"
        aria-label={note ? `Edit ${label}` : `Add ${label}`}
        onClick={() => setDraft(note ?? "")}
        className={cx(
          "min-h-9 max-w-full text-left text-[13px] underline-offset-2 hover:underline",
          note ? "font-medium text-[var(--accent-strong)]" : "text-muted",
        )}
      >
        {note ? <span className="break-words">“{note}”</span> : placeholder}
      </button>
    );
  }

  function finish() {
    const next = (draft ?? "").trim() || null;
    if (next !== note) onSave(next);
    setDraft(null);
  }

  return (
    <input
      autoFocus
      aria-label={label}
      value={draft}
      maxLength={200}
      placeholder="e.g. less spicy"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          setDraft(null);
        }
      }}
      className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-[16px] text-ink focus:border-[var(--accent)] sm:text-[14px]"
    />
  );
}
