"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BUSINESS_TYPES, BUSINESS_TYPE_LABEL } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { isImage, prepareImage } from "@/lib/image";
import { mediaUrl } from "@/lib/preview";
import { uploadToTicket } from "@/lib/upload";
import type { UploadTicket } from "@/lib/types";
import { useSession } from "@/components/session";
import { useConfirm } from "@/components/confirm";
import { Banner, Button, Field, Input, Select, cx } from "@/components/ui";

export default function SettingsPage() {
  const { current, me, refreshBusinesses } = useSession();
  const confirm = useConfirm();
  const logoInput = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    name: "",
    type: "restaurant" as (typeof BUSINESS_TYPES)[number],
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    vanitySlug: "",
  });
  const [logoPath, setLogoPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!current) return;
    setForm({
      name: current.name,
      type: current.type,
      addressLine1: current.addressLine1 ?? "",
      addressLine2: current.addressLine2 ?? "",
      city: current.city ?? "",
      state: current.state ?? "",
      postalCode: current.postalCode ?? "",
      vanitySlug: current.vanitySlug ?? "",
    });
    setLogoPath(current.logoPath);
  }, [current]);

  if (!current) return null;

  async function uploadLogo(file: File) {
    if (!current || !isImage(file)) return;
    // PNG, and small: this logo is embedded into bills and printed QR cards,
    // and a PDF cannot carry WebP.
    const blob = await prepareImage(file, { format: "png", maxEdge: 512 });
    const ticket = await api.post<UploadTicket>(
      `/businesses/${current.id}/logo/upload-url`,
    );
    await uploadToTicket(ticket, blob);
    setLogoPath(ticket.path);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    setSaving(true);
    setError(null);
    setFieldErrors({});
    try {
      await api.patch(`/businesses/${current.id}`, {
        name: form.name,
        type: form.type,
        addressLine1: form.addressLine1 || null,
        addressLine2: form.addressLine2 || null,
        city: form.city || null,
        state: form.state || null,
        postalCode: form.postalCode || null,
        vanitySlug: form.vanitySlug || null,
        logoPath,
      });
      await refreshBusinesses();
      setSaved(true);
      setTimeout(() => setSaved(false), 2200);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors ?? {});
      } else {
        setError("Could not save. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-5 py-8 sm:px-6 sm:py-10 lg:px-10 lg:py-12">
      <header className="mb-8">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">Settings</h1>
        <p className="mt-1 text-[14.5px] text-muted">
          Signed in as {me?.email ?? me?.phone}.
        </p>
      </header>

      <form onSubmit={save} className="space-y-6">
        {error && <Banner>{error}</Banner>}

        <div className="flex items-center gap-4">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border border-line bg-raised">
            {logoPath ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mediaUrl(logoPath)} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[20px] font-semibold text-faint">
                {form.name.slice(0, 1).toUpperCase() || "?"}
              </div>
            )}
          </div>
          <div>
            <Button type="button" size="sm" onClick={() => logoInput.current?.click()}>
              {logoPath ? "Replace logo" : "Add a logo"}
            </Button>
            {logoPath && (
              <button
                type="button"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Remove your logo?",
                    body: "It comes off your menu and your printed QR cards once you save.",
                    confirmLabel: "Remove logo",
                  });
                  if (ok) setLogoPath(null);
                }}
                className="ml-2 text-[13px] text-faint hover:text-ink"
              >
                Remove
              </button>
            )}
            <p className="mt-1.5 text-[12.5px] text-faint">
              Appears on your menu and on the printed QR card.
            </p>
          </div>
          <input
            ref={logoInput}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void uploadLogo(file);
            }}
          />
        </div>

        <Field label="Business name" error={fieldErrors.name}>
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
          />
        </Field>

        <Field label="Type">
          <Select
            value={form.type}
            onChange={(e) =>
              setForm({ ...form, type: e.target.value as (typeof BUSINESS_TYPES)[number] })
            }
          >
            {BUSINESS_TYPES.map((t) => (
              <option key={t} value={t}>
                {BUSINESS_TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label="Custom menu address"
          optional
          error={fieldErrors.vanitySlug}
          hint={`supermenu.irad.solutions/${form.vanitySlug || current.publicCode.toLowerCase()} — your printed code keeps working either way.`}
        >
          <Input
            value={form.vanitySlug}
            onChange={(e) =>
              setForm({ ...form, vanitySlug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })
            }
            placeholder="kumar-coffee"
          />
        </Field>

        <fieldset className="space-y-3 border-t border-line pt-6">
          <legend className="text-[13px] font-semibold uppercase tracking-[0.12em] text-faint">
            Address
          </legend>
          <p className="text-[13px] text-muted">
            Optional. Shown at the top of your menu.
          </p>
          <Field label="Street" optional>
            <Input
              value={form.addressLine1}
              onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
              placeholder="12 Residency Road"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="City" optional>
              <Input
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
              />
            </Field>
            <Field label="State" optional>
              <Input
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
              />
            </Field>
            <Field label="PIN code" optional>
              <Input
                value={form.postalCode}
                onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
                className="tnum"
              />
            </Field>
          </div>
        </fieldset>

        <div className={cx("flex flex-wrap items-center gap-3 border-t border-line pt-6")}>
          <Button
            type="submit"
            variant="primary"
            className="w-full sm:w-auto"
            loading={saving}
          >
            Save changes
          </Button>
          {saved && <span className="text-[13.5px] text-muted">Saved.</span>}
        </div>
      </form>

      {/* ── Kitchen staff ────────────────────────────────────────────────── */}
      <section className="mt-10 rounded-2xl border border-line bg-surface p-5">
        <h2 className="font-display text-[15px] font-semibold text-ink">Kitchen staff</h2>
        <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
          Create logins for kitchen staff. They see orders and dishes, never prices,
          bills, or this settings page.
        </p>
        <Link
          href="/settings/staff"
          className="spring mt-3 inline-flex h-9 items-center rounded-xl border border-line bg-surface px-3.5 text-[13px] font-medium text-ink hover:border-line-hover hover:bg-hover active:scale-[0.985]"
        >
          Manage kitchen staff
        </Link>
      </section>

      {/* ── Printing ─────────────────────────────────────────────────────── */}
      <section className="mt-10 rounded-2xl border border-line bg-surface p-5">
        <h2 className="font-display text-[15px] font-semibold text-ink">Printing</h2>
        <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
          Set up the PC and printer that print a kitchen ticket for every order
          you accept.
        </p>
        <Link
          href="/settings/printing"
          className="spring mt-3 inline-flex h-9 items-center rounded-xl border border-line bg-surface px-3.5 text-[13px] font-medium text-ink hover:border-line-hover hover:bg-hover active:scale-[0.985]"
        >
          Manage printing
        </Link>
      </section>

      {/* ── Danger zone ──────────────────────────────────────────────────── */}
      <section className="mt-12 rounded-2xl border border-[rgba(179,38,30,0.25)] bg-[rgba(179,38,30,0.04)] p-5">
        <h2 className="mb-1 font-display text-[15px] font-semibold text-[#B3261E] dark:text-[#FCA5A5]">
          Warning
        </h2>
        <p className="text-[13.5px] leading-relaxed text-muted">
          Permanently delete your account and all associated businesses, menus, and order history.
          This cannot be undone.
        </p>
        <button
          type="button"
          onClick={async () => {
            const step1 = await confirm({
              title: "Delete your account?",
              body: "This will permanently remove your account, all businesses, menus, and order history. You cannot undo this.",
              confirmLabel: "Yes, continue",
              tone: "destructive" as never,
            });
            if (!step1) return;
            const step2 = await confirm({
              title: "Are you absolutely sure?",
              body: `Type your email or phone to confirm: ${me?.email ?? me?.phone}. All data will be gone forever.`,
              confirmLabel: "Delete everything",
              tone: "destructive" as never,
            });
            if (!step2) return;
            try {
              await api.del(`/me`);
              window.location.href = "/login";
            } catch {
              setError("Could not delete account. Please contact support.");
            }
          }}
          className="spring mt-4 inline-flex h-9 items-center rounded-xl border border-[rgba(179,38,30,0.3)] px-3.5 text-[13px] font-medium text-[#B3261E] hover:bg-[rgba(179,38,30,0.1)] active:scale-[0.985] dark:border-[rgba(248,113,113,0.35)] dark:text-[#FCA5A5] dark:hover:bg-[rgba(248,113,113,0.12)]"
        >
          Delete account permanently
        </button>
      </section>
    </div>
  );
}
