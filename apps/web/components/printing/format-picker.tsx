"use client";

import { useMemo, useState } from "react";
import type { KotPaper, PaperWidth, PrintedOn } from "@menu/shared";
import { useSession } from "@/components/session";
import { Banner, cx } from "@/components/ui";
import { ApiError, api } from "@/lib/api-client";
import { BILL_CHOICES, KOT_CHOICES, samples } from "@/lib/printing/formats";
import { PaperPreview } from "./paper-preview";

type Field = "billFormat" | "kotFormat";

/** Which layout bills and kitchen tickets print in. Saved as it is chosen. */
export function FormatPicker({ paperWidth }: { paperWidth: PaperWidth }) {
  const { current, refreshBusinesses } = useSession();
  /** Chosen and still being saved. */
  const [saving, setSaving] = useState<{ field: Field; id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sample = useMemo(() => {
    if (!current) return null;
    const city = [current.city, current.state].filter(Boolean).join(", ");
    return samples({
      name: current.name,
      addressLines: [
        current.addressLine1,
        current.addressLine2,
        [city, current.postalCode].filter(Boolean).join(" "),
      ].flatMap((l) => (l?.trim() ? [l.trim()] : [])),
    });
  }, [current]);

  if (!current || !sample) return null;
  const businessId = current.id;

  async function choose(field: Field, id: string) {
    if (saving) return;
    setSaving({ field, id });
    setError(null);
    try {
      await api.patch(`/businesses/${businessId}`, { [field]: id });
      await refreshBusinesses();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setSaving(null);
    }
  }

  const on = { width: paperWidth, businessName: current.name, billFormat: "classic", kotFormat: "classic" };
  const group = (field: Field, title: string, choices: { id: string; name: string; about: string }[], paper: KotPaper) => (
    <Choices
      field={field}
      title={title}
      choices={choices}
      chosen={saving?.field === field ? saving.id : current[field]}
      busy={saving !== null}
      paper={paper}
      on={on}
      onChoose={(id) => void choose(field, id)}
    />
  );

  return (
    <section className="mt-10">
      <h2 className="text-[20px] font-semibold tracking-tight">Print format</h2>
      <p className="mt-1 text-[14.5px] text-muted">
        How your bills and kitchen tickets look on paper. The next one to print uses what you choose.
        Downloaded PDF bills stay as they are.
      </p>
      {error && (
        <div className="mt-4">
          <Banner>{error}</Banner>
        </div>
      )}
      {group("billFormat", "Bill", BILL_CHOICES, sample.bill)}
      {group("kotFormat", "Kitchen ticket (KOT)", KOT_CHOICES, sample.kot)}
    </section>
  );
}

function Choices({
  field, title, choices, chosen, busy, paper, on, onChoose,
}: {
  field: Field;
  title: string;
  choices: { id: string; name: string; about: string }[];
  chosen: string;
  busy: boolean;
  paper: KotPaper;
  on: PrintedOn;
  onChoose: (id: string) => void;
}) {
  return (
    <fieldset className="mt-6" aria-busy={busy}>
      <legend className="mb-3 text-[16px] font-semibold text-ink">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {choices.map((c) => (
          <label
            key={c.id}
            className={cx(
              "flex cursor-pointer flex-col rounded-2xl border bg-surface p-4 focus-within:ring-2 focus-within:ring-[var(--accent)]",
              chosen === c.id ? "border-[var(--accent)]" : "border-line",
            )}
          >
            <span className="flex items-center gap-2.5 text-[15px] font-medium text-ink">
              <input
                type="radio"
                name={field}
                value={c.id}
                aria-label={`${title}: ${c.name}`}
                aria-describedby={`${field}-${c.id}`}
                className="size-4 accent-[var(--accent)]"
                checked={chosen === c.id}
                onChange={() => onChoose(c.id)}
              />
              {c.name}
            </span>
            <span id={`${field}-${c.id}`} className="mt-1 text-[13px] text-muted">
              {c.about}
            </span>
            <span className="mt-3 block overflow-hidden rounded-lg border border-line">
              <PaperPreview paper={paper} on={{ ...on, [field]: c.id }} />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
