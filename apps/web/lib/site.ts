/**
 * The product's public name and address, for the landing page, its
 * metadata, the sitemap and the structured data.
 *
 * The product was "menu" at menu.irad.solutions and is now SuperMenu. Old
 * names stay in LEGACY_* so search engines can tie them to the current one;
 * the old host itself keeps working through the 308 redirect that the
 * rename branch (feat/supermenu-and-kitchen-account) adds to next.config.
 * Mirrors `@menu/shared` brand.ts on that branch — once both are merged
 * this file should re-export from there.
 *
 * `NEXT_PUBLIC_SITE_URL` overrides the origin for previews.
 */
export const BRAND_NAME = "SuperMenu";
/**
 * Lowercase, and only ever an address. The name we show people is BRAND_NAME
 * on its own — the domain is never appended to it.
 */
export const SITE_HOST = "supermenu.irad.solutions";
export const LEGACY_BRAND_NAMES = [
  "supermenu",
  "supermenu.irad",
  "supermenu.irad.solutions",
  "menu.irad",
  "menu.irad.solutions",
] as const;
export const LEGACY_SITE_HOSTS = ["menu.irad.solutions"] as const;
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? `https://${SITE_HOST}`).replace(/\/$/, "");

/** The logo's two colours. Mirrors @menu/shared brand.ts. Never --accent. */
export const BRAND_INK = "#111113";
export const BRAND_ORANGE = "#FEA102";

export const COMPANY_NAME = "irad.solutions";
export const COMPANY_URL = "https://irad.solutions";

export const TOUR = {
  src: "/media/tour-720p.mp4",
  poster: "/media/tour-poster.jpg",
  /** ISO 8601, for VideoObject structured data. */
  duration: "PT4M16S",
  label: "4:16",
  uploadDate: "2026-10-22",
} as const;
