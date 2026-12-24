/**
 * The product's name, address and logo colours, in one place.
 *
 * The product was called "menu" at menu.irad.solutions. It is now SuperMenu.
 * The old host stays in LEGACY_SITE_HOSTS because QR codes already printed
 * on tables and cards point at it forever — it must keep resolving.
 */
export const BRAND_NAME = "SuperMenu";

/**
 * The hostname, and only the hostname.
 *
 * Stays lowercase because it is matched against, compared and concatenated
 * into URLs. It is also not the brand: the name we show people is
 * BRAND_NAME on its own, never the name with the domain stuck on the end.
 * Use this only where the string is genuinely an address someone could go to.
 */
export const SITE_HOST = "supermenu.irad.solutions";
export const SITE_URL = `https://${SITE_HOST}`;
export const LEGACY_SITE_HOSTS = ["menu.irad.solutions"] as const;

/**
 * The logo's two colours.
 *
 * Fixed values, never `--accent`: a tenant can theme their menu violet or
 * cyan, and our own mark must not follow them or it stops being our mark.
 * Mirrored in apps/web/lib/site.ts and in the static SVGs under
 * apps/web/public — change them together.
 */
export const BRAND_INK = "#111113";
export const BRAND_ORANGE = "#FEA102";
