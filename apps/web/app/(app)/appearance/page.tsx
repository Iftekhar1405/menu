"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ACCENTS,
  FONT_PAIRINGS,
  LAYOUT_META,
  THEME_LAYOUTS,
  type ThemeLayout,
} from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { toPreviewMenu } from "@/lib/preview";
import { sampleMenu } from "@/lib/sample-menu";
import type { Category } from "@/lib/types";
import { useSession } from "@/components/session";
import { PreviewButton, PreviewRail } from "@/components/menu-preview";
import { THEMES, useTheme, type ColorTheme } from "@/components/theme-provider";
import { Banner, Button, cx } from "@/components/ui";

export default function AppearancePage() {
  const { current, refreshBusinesses } = useSession();
  const { theme, setTheme } = useTheme();
  const [categories, setCategories] = useState<Category[]>([]);
  const [layout, setLayout] = useState<ThemeLayout>("editorial");
  const [accent, setAccent] = useState<string>(ACCENTS[0]!.hex);
  const [font, setFont] = useState<string>(FONT_PAIRINGS[0]!.id);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!current) return;
    setLayout(current.themeLayout);
    setAccent(current.themeAccent);
    setFont(current.themeFont);
    const data = await api.get<Category[]>(`/businesses/${current.id}/menu`);
    setCategories(data);
  }, [current]);

  useEffect(() => {
    void load();
  }, [load]);

  const preview = useMemo(() => {
    if (!current) return null;
    const hasItems = categories.some((c) => c.items.length > 0);
    if (!hasItems) return sampleMenu({ layout, accent, fontPairing: font });
    return toPreviewMenu(current, categories, { layout, accent, fontPairing: font });
  }, [current, categories, layout, accent, font]);

  if (!current) return null;

  const dirty =
    layout !== current.themeLayout ||
    accent !== current.themeAccent ||
    font !== current.themeFont;

  async function save() {
    if (!current) return;
    setSaving(true);
    setError(null);
    try {
      await api.patch(`/businesses/${current.id}`, {
        themeLayout: layout,
        themeAccent: accent,
        themeFont: font,
      });
      await refreshBusinesses();
      setSaved(true);
      setTimeout(() => setSaved(false), 2200);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your appearance settings. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function pickTheme(next: ColorTheme, hex: string) {
    setTheme(next);
    setAccent(hex);
  }

  return (
    <div className="lg:grid lg:h-full lg:overflow-hidden lg:grid-cols-[minmax(0,1fr)_400px]">
      <div className="flex min-h-0 flex-col lg:h-full lg:overflow-hidden">
        <header className="shrink-0 border-b border-line bg-paper px-5 pb-5 pt-7 sm:px-6 lg:px-10 lg:pt-8">
          <div className="mx-auto flex w-full max-w-2xl items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
                Menu design
              </h1>
              <p className="mt-1 text-[14.5px] text-muted">
                Choose a color theme, layout, and typeface for the app and your menu.
              </p>
            </div>
            <div className="shrink-0 lg:hidden">
              <PreviewButton menu={preview} />
            </div>
          </div>
        </header>

        <div className="scroll-quiet flex-1 px-5 py-7 sm:px-6 lg:overflow-y-auto lg:px-10 lg:py-8">
          <div className="mx-auto w-full max-w-2xl">
            {error && <div className="mb-6"><Banner>{error}</Banner></div>}

            {/* ── Whole app + menu color theme (4 options) ─────────────────── */}
            <section className="mb-9">
              <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
                Color Theme
              </h2>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {THEMES.map((t) => {
                  const active = theme === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      onClick={() => pickTheme(t.value, t.color)}
                      aria-pressed={active}
                      className={cx(
                        "spring flex items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-left",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-card"
                          : "border-line bg-surface hover:border-line-hover hover:bg-hover",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="h-5 w-5 shrink-0 rounded-full ring-2 ring-black/10 dark:ring-white/20"
                        style={{ background: t.color }}
                      />
                      <span className="truncate text-[14px] font-semibold text-ink">
                        {t.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2.5 text-[12.5px] text-muted">
                Applies to the whole dashboard straight away and updates your menu accent when saved.
              </p>
            </section>

            {/* ── Menu layout ──────────────────────────────────────────────── */}
            <section className="mb-9">
              <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
                Menu Layout
              </h2>
              <div className="space-y-2">
                {THEME_LAYOUTS.map((id) => {
                  const meta = LAYOUT_META[id];
                  const active = layout === id;
                  return (
                    <button
                      key={id}
                      onClick={() => setLayout(id)}
                      aria-pressed={active}
                      className={cx(
                        "spring block w-full rounded-2xl border p-4 text-left",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-line bg-surface hover:border-line-hover hover:bg-hover",
                      )}
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="font-display text-[15px] font-semibold text-ink">
                          {meta.name}
                        </span>
                        <span className="text-[12px] text-muted">{meta.suits}</span>
                      </span>
                      <span className="mt-1 block text-[13.5px] leading-relaxed text-muted">
                        {meta.blurb}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* ── Menu typography ──────────────────────────────────────────── */}
            <section className="mb-9">
              <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
                Menu Typography
              </h2>
              <div className="grid gap-2 sm:grid-cols-2">
                {FONT_PAIRINGS.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFont(f.id)}
                    aria-pressed={font === f.id}
                    className={cx(
                      "spring rounded-2xl border p-3.5 text-left",
                      font === f.id
                        ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                        : "border-line bg-surface hover:border-line-hover hover:bg-hover",
                    )}
                  >
                    <span
                      className="block text-[19px] leading-tight text-ink"
                      style={{ fontFamily: f.displayStack }}
                    >
                      {f.name}
                    </span>
                    <span className="mt-0.5 block text-[12.5px] text-muted">
                      {f.display} with {f.body}
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <div className="flex flex-wrap items-center gap-3 pb-4">
              <Button
                variant="primary"
                className="w-full sm:w-auto"
                onClick={() => void save()}
                loading={saving}
                disabled={!dirty}
              >
                {dirty ? "Save changes" : "Saved"}
              </Button>
              {saved && <span className="text-[13.5px] text-muted">Your menu is updated.</span>}
            </div>
          </div>
        </div>
      </div>

      <PreviewRail
        menu={preview}
        scale={0.82}
        className="hidden border-l border-line bg-surface lg:block"
      />
    </div>
  );
}
