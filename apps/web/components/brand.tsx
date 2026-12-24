import {
  BRAND_INK,
  BRAND_ORANGE,
  MARK_DOME,
  MARK_GLEAM,
  MARK_GLEAM_WIDTH,
  MARK_KNOB,
  MARK_PLATE,
  MARK_SIZE,
  MARK_STEAM_SHORT,
  MARK_STEAM_SHORT_WIDTH,
  MARK_STEAM_TALL,
  MARK_STEAM_TALL_WIDTH,
  MARK_TILE_RADIUS,
} from "@menu/shared";

/**
 * One source for the mark and the wordmark.
 *
 * Deliberately importing no React helper: this renders inside server
 * components (the signup layout, the public menu footer) as well as client
 * ones, and pulling in something from a "use client" module would make it
 * unusable from the server half. The geometry comes from @menu/shared, which
 * is plain constants and safe on both sides.
 */

/**
 * The cloche, on its tile.
 *
 * The colours are fixed rather than inherited. The whole interface is built
 * so the tenant's accent is the only colour in it, and for a while the mark
 * took that accent too — which meant a restaurant on the violet theme saw a
 * violet SuperMenu logo. A logo that changes colour per customer is not a
 * logo, so this one stays orange on ink everywhere.
 */
export function Mark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${MARK_SIZE} ${MARK_SIZE}`}
      aria-hidden="true"
      className={["shrink-0", className].filter(Boolean).join(" ")}
    >
      <rect
        width={MARK_SIZE}
        height={MARK_SIZE}
        rx={MARK_TILE_RADIUS}
        fill={BRAND_INK}
      />
      <path
        d={MARK_STEAM_TALL}
        fill="none"
        stroke={BRAND_ORANGE}
        strokeWidth={MARK_STEAM_TALL_WIDTH}
        strokeLinecap="round"
      />
      <path
        d={MARK_STEAM_SHORT}
        fill="none"
        stroke={BRAND_ORANGE}
        strokeWidth={MARK_STEAM_SHORT_WIDTH}
        strokeLinecap="round"
      />
      <circle cx={MARK_KNOB.cx} cy={MARK_KNOB.cy} r={MARK_KNOB.r} fill={BRAND_ORANGE} />
      <path d={MARK_DOME} fill={BRAND_ORANGE} />
      <rect
        x={MARK_PLATE.x}
        y={MARK_PLATE.y}
        width={MARK_PLATE.width}
        height={MARK_PLATE.height}
        rx={MARK_PLATE.radius}
        fill={BRAND_ORANGE}
      />
      <path
        d={MARK_GLEAM}
        fill="none"
        stroke="#FFFFFF"
        strokeWidth={MARK_GLEAM_WIDTH}
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Mark plus name.
 *
 * The name is "SuperMenu" and nothing else. It used to carry ".irad" or
 * ".irad.solutions" behind it, from when the product was named after the host
 * it sat on; the domain is where we live, not what we are called, so it is
 * gone from the wordmark. SITE_HOST still exists for the handful of places
 * that are showing someone an address they can actually go to.
 *
 * "Super" takes the surrounding ink colour so the wordmark works on a light
 * page and a dark one without being told which it is on; "Menu" is always the
 * brand orange, which is the split the logo is built on.
 */
export function Wordmark({
  size = 20,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      className={["inline-flex items-center gap-2", className]
        .filter(Boolean)
        .join(" ")}
    >
      <Mark size={size} />
      <span
        className="font-display font-semibold tracking-tight text-ink"
        style={{ fontSize: size * 0.72 }}
      >
        Super
        <span style={{ color: BRAND_ORANGE }}>Menu</span>
      </span>
    </span>
  );
}
