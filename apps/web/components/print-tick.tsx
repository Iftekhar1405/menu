"use client";

/** "Print bill", "Print KOT": a tick the size of a thumb. */
export function PrintTick({
  label,
  checked,
  onChange,
  className = "",
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  className?: string;
}) {
  return (
    <label className={`flex min-h-11 cursor-pointer select-none items-center gap-2.5 text-[15px] text-ink ${className}`}>
      <input
        type="checkbox"
        className="size-5 shrink-0 accent-[var(--accent)]"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}
