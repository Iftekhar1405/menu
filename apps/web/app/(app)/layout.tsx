"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import { SessionProvider, useSession } from "@/components/session";
import { Button, cx, Sheet, SheetGrabber } from "@/components/ui";
import { Wordmark } from "@/components/brand";
import { ConfirmProvider } from "@/components/confirm";
import { useSignOut } from "@/components/sign-out";
import { NotificationsProvider } from "@/components/notifications/provider";
import { NotificationBell } from "@/components/notifications/bell";
import { NotificationToasts } from "@/components/notifications/toasts";
import { ParcelIcon } from "@/components/parcels/parcel-tag";
import { ThemeToggle } from "@/components/theme-toggle";
import { canSee, navFor, type NavItem, type Role } from "@/lib/nav";

/** Icons for each nav entry, keyed by href. Kept separate from nav.ts so
 * that file stays free of React and can run under a node test environment.
 */
const ICONS: Record<string, ComponentType> = {
  "/dashboard": OverviewIcon, "/orders": OrdersIcon, "/menu": MenuIcon,
  "/dishes": MenuIcon, "/tables": TablesIcon, "/parcels": ParcelIcon, "/sales": SalesIcon,
  "/insights": InsightsIcon, "/billing": BillingIcon,
  "/appearance": AppearanceIcon, "/qr": QrIcon, "/merch": CardsIcon,
  "/settings": SettingsIcon, "/admin": CardsIcon, "/tutorial": TutorialIcon, "/account": AccountIcon,
};

/** How many of those get their own tab. The rest go behind More. */
const TABS = 4;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <ConfirmProvider>
        <Shell>{children}</Shell>
      </ConfirmProvider>
    </SessionProvider>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { current, businesses, setCurrentId, loading, error, retry, me } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const signOut = useSignOut();
  const [moreOpen, setMoreOpen] = useState(false);

  const role = (me?.role ?? "owner") as Role;
  const items = navFor(role);
  const tabs = items.slice(0, TABS);
  const rest = items.slice(TABS);

  /*
   * Two gates, one effect, and the order between them matters.
   *
   * An owner-created account must change its PIN before anything else works
   * — that check has to run first and `return` on a redirect, because if the
   * section gate below ran first a kitchen user who owes a PIN change and
   * lands on `/settings` would be bounced to `/orders` and then immediately
   * on to `/change-pin`, a visible double redirect.
   *
   * `/change-pin` is in every role's allow-list in `lib/nav.ts`, so once
   * `mustChangePin` is cleared the second branch can never bounce the user
   * off the page they're already sitting on — no loop.
   *
   * This is cosmetic only, same as `canSee` itself: it stops a stale tab or
   * a typed URL from rendering a screen this account shouldn't see. The real
   * boundary is `MustChangePinGuard` on the API, which refuses every other
   * route server-side regardless of what this effect does.
   */
  useEffect(() => {
    if (loading || !me) return;
    if (me.mustChangePin && pathname !== "/change-pin") {
      router.replace("/change-pin");
      return;
    }
    if (!me.mustChangePin && !canSee(role, pathname)) router.replace("/orders");
  }, [loading, me, role, pathname, router]);

  if (loading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 rounded-full border-2 border-line border-t-[var(--accent)] animate-spin" />
          <p className="text-[13px] text-faint">Loading…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center px-6">
        <div className="text-center animate-float-up">
          <div className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5M12 16h.01" strokeLinecap="round" />
            </svg>
          </div>
          <p className="text-[16px] font-semibold text-ink">{error}</p>
          <p className="mt-1.5 text-[13.5px] text-muted">
            Your work is safe. Check the connection and try again.
          </p>
          <Button variant="primary" className="mt-5" onClick={retry}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <NotificationsProvider key={current?.id ?? "none"} businessId={current?.id ?? null}>
      <div className="min-w-0 lg:grid lg:h-[100dvh] lg:overflow-hidden lg:grid-cols-[240px_minmax(0,1fr)]">

        {/* ── Mobile header ──────────────────────────────────────────────── */}
        <header className="chrome-blur pt-safe px-edge sticky top-0 z-30 flex h-14 items-center justify-between gap-3 lg:hidden">
          <Link href="/dashboard" className="flex items-center">
            <Wordmark size={22} />
          </Link>
          <div className="flex min-w-0 items-center gap-1.5">
            {current && (
              <span className="min-w-0 truncate text-[13px] text-muted">{current.name}</span>
            )}
            <NotificationBell className="-mr-1.5" />
          </div>
        </header>

        {/* ── Desktop sidebar ────────────────────────────────────────────── */}
        <aside className="sidebar-surface hidden min-w-0 lg:flex lg:flex-col lg:h-full lg:overflow-y-auto">
          <div className="flex h-full min-w-0 flex-col px-3.5 py-5">

            {/* Logo + bell */}
            <div className="mb-4 flex items-center justify-between gap-2 border-b border-[var(--sidebar-line)] px-2 pb-4">
              <Link href="/dashboard" className="spring flex items-center rounded-lg py-0.5 hover:opacity-85">
                <Wordmark size={26} />
              </Link>
              <NotificationBell />
            </div>

            {/* Business switcher */}
            {businesses.length > 1 && (
              <div className="relative mb-3">
                <select
                  aria-label="Choose a business"
                  value={current?.id ?? ""}
                  onChange={(e) => setCurrentId(e.target.value)}
                  className="spring h-10 w-full min-w-0 appearance-none rounded-xl border border-line bg-surface pl-3 pr-8 text-[13px] font-medium text-ink shadow-card hover:border-line-hover hover:bg-hover"
                >
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </div>
            )}

            {/* Nav */}
            <nav aria-label="Sections" className="scroll-quiet -mx-1 flex min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-2">
              {items.map((item, idx) => {
                const active = pathname === item.href;
                const Icon = ICONS[item.href]!;
                const showDivider =
                  idx > 0 && (item.href === "/sales" || item.href === "/appearance");
                return (
                  <div key={item.href}>
                    {showDivider && (
                      <div aria-hidden="true" className="mx-2 my-2 border-t border-[var(--sidebar-line)]" />
                    )}
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cx(
                        "spring group flex h-10 shrink-0 items-center gap-3 whitespace-nowrap rounded-xl pl-3.5 pr-3 text-[13.5px]",
                        active
                          ? "nav-active-pip bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)] ring-1 ring-inset ring-[rgba(var(--accent-rgb),0.28)]"
                          : "font-medium text-ink/80 hover:bg-hover hover:text-ink hover:ring-1 hover:ring-inset hover:ring-[var(--line)]",
                      )}
                    >
                      <span className={cx(
                        "spring flex h-5 w-5 shrink-0 items-center justify-center",
                        active
                          ? "text-[var(--accent-strong)]"
                          : "text-muted group-hover:text-[var(--accent)]",
                      )}>
                        <Icon />
                      </span>
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </div>
                );
              })}
            </nav>

            {/* Bottom area */}
            <div className="mt-3 min-w-0 space-y-2.5 border-t border-[var(--sidebar-line)] pt-3.5">
              {/* Theme toggle */}
              <div className="px-1">
                <ThemeToggle />
              </div>
              {/* Business name + sign out */}
              <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 shadow-card">
                <p className="min-w-0 truncate text-[13px] font-semibold text-ink" title={current?.name}>
                  {current?.name}
                </p>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="spring inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2 py-1 text-[12px] font-medium text-muted hover:border-line hover:bg-hover hover:text-ink"
                >
                  <SignOutIcon />
                  Sign out
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* ── Page content ──────────────────────────────────────────────── */}
        {/* relative: absolutely positioned children (sr-only text included) must
            scroll with this pane, not stretch the document behind it. */}
        <main className="pb-tabs relative min-w-0 lg:pb-0 lg:h-full lg:overflow-y-auto">{children}</main>

        {/* ── Mobile tab bar ─────────────────────────────────────────────── */}
        <nav
          aria-label="Sections"
          data-testid="tab-bar"
          className="chrome-blur pb-safe px-safe fixed inset-x-0 bottom-0 z-30 flex border-t border-line lg:hidden"
        >
          {tabs.map((item) => (
            <Tab key={item.href} item={item} active={pathname === item.href} />
          ))}
          {rest.length > 0 && (
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              className={cx(
                "spring flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2",
                rest.some((i) => i.href === pathname)
                  ? "text-[var(--accent)]"
                  : "text-faint",
              )}
            >
              <MoreIcon />
              <span className="text-[10.5px] font-medium leading-none">More</span>
            </button>
          )}
        </nav>

        {/* ── More sheet ─────────────────────────────────────────────────── */}
        {moreOpen && (
          <Sheet label="More sections" onClose={() => setMoreOpen(false)}>
            <SheetGrabber />
            <header className="flex items-center justify-between px-5 py-3.5">
              <h2 className="font-display text-[17px] font-semibold">More</h2>
              <button
                onClick={() => setMoreOpen(false)}
                className="spring h-11 px-2 text-[14px] text-muted hover:text-ink"
              >
                Done
              </button>
            </header>

            <div className="scroll-quiet overscroll-contain-y flex-1 overflow-y-auto px-5 pb-5 space-y-4">
              {businesses.length > 1 && (
                <label className="block">
                  <span className="mb-1.5 block text-[13px] font-medium text-ink">Business</span>
                  <select
                    aria-label="Choose a business"
                    value={current?.id ?? ""}
                    onChange={(e) => setCurrentId(e.target.value)}
                    className="h-11 w-full min-w-0 rounded-xl border border-line bg-raised px-3 text-[16px]"
                  >
                    {businesses.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </label>
              )}

              <ul className="overflow-hidden rounded-2xl border border-line">
                {rest.map((item, i) => {
                  const active = pathname === item.href;
                  const Icon = ICONS[item.href]!;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMoreOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={cx(
                          "spring flex h-[52px] items-center gap-3 px-4 text-[15px]",
                          i > 0 && "border-t border-line",
                          active
                            ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-strong)]"
                            : "bg-surface text-ink hover:bg-hover",
                        )}
                      >
                        <span className={cx(active ? "text-[var(--accent)]" : "text-faint")}>
                          <Icon />
                        </span>
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>

              <button
                onClick={() => { setMoreOpen(false); void signOut(); }}
                className="spring w-full h-12 rounded-2xl border border-line bg-surface text-[15px] text-muted hover:bg-hover hover:text-ink hover:border-line-hover"
              >
                Sign out
              </button>
            </div>
          </Sheet>
        )}

        <NotificationToasts />
      </div>
    </NotificationsProvider>
  );
}

function Tab({
  item,
  active,
}: {
  item: NavItem;
  active: boolean;
}) {
  const Icon = ICONS[item.href]!;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "spring flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2",
        active ? "text-[var(--accent)]" : "text-faint",
      )}
    >
      <Icon />
      <span className="w-full truncate px-1 text-center text-[10.5px] font-medium leading-none">
        {item.label}
      </span>
    </Link>
  );
}

/* ── Icons ─────────────────────────────────────────────────────────────────
 * Line drawings at a single weight, sized to the tab bar.
 */

function icon(path: React.ReactNode) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

function TutorialIcon() {
  return icon(
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M10.5 9.5v5l4-2.5Z" />
    </>,
  );
}

function OverviewIcon() {
  return icon(
    <>
      <rect x="3" y="3" width="7" height="8" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="11" width="7" height="10" rx="1.5" />
    </>,
  );
}

function OrdersIcon() {
  return icon(
    <>
      <path d="M4 7h16l-1.2 12.1a2 2 0 0 1-2 1.9H7.2a2 2 0 0 1-2-1.9Z" />
      <path d="M8.5 7V5.5a3.5 3.5 0 0 1 7 0V7" />
    </>,
  );
}

function MenuIcon() {
  return icon(
    <>
      <path d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>,
  );
}

function TablesIcon() {
  return icon(
    <>
      <circle cx="12" cy="9" r="5" />
      <path d="M12 14v7M8 21h8" />
    </>,
  );
}

function SalesIcon() {
  return icon(
    <>
      <path d="M4 4h16v16H4Z" />
      <path d="M4 9h16M9 9v11" />
    </>,
  );
}

function InsightsIcon() {
  return icon(
    <>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </>,
  );
}

function BillingIcon() {
  return icon(
    <>
      <path d="M6 3h12v18l-3-1.8L12 21l-3-1.8L6 21Z" />
      <path d="M9.5 8h5M9.5 12h5" />
    </>,
  );
}

function QrIcon() {
  return icon(
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <path d="M14 14h3v3h-3zM20 20h1M14 20h1M20 14h1" />
    </>,
  );
}

function CardsIcon() {
  return icon(
    <>
      <rect x="2.5" y="6" width="19" height="13" rx="2.5" />
      <path d="M2.5 10.5h19M6.5 15h4" />
    </>,
  );
}

function SettingsIcon() {
  return icon(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" />
    </>,
  );
}

function AccountIcon() {
  return icon(
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>,
  );
}

function AppearanceIcon() {
  return icon(
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.6 0 2.7-.8 2.7-1.9 0-.9-.7-1.6-.7-2.5 0-1.1.9-2 2-2h1.8A2.7 2.7 0 0 0 20.5 11 7.5 7.5 0 0 0 12 3.5Z" />
      <circle cx="7.8" cy="11" r="1" fill="currentColor" stroke="none" />
      <circle cx="10.5" cy="7.8" r="1" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="8.2" r="1" fill="currentColor" stroke="none" />
      <circle cx="7.8" cy="15" r="1" fill="currentColor" stroke="none" />
    </>,
  );
}

function SignOutIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5M21 12H9" />
    </svg>
  );
}

function MoreIcon() {
  return icon(
    <>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>,
  );
}

