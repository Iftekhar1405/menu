import Link from "next/link";
import { cx } from "@/components/ui";
import { ParcelIcon } from "./parcel-tag";

/** Tables and parcels are one till, a tap apart. */
export function FloorTabs({ on, parcels }: { on: "tables" | "parcels"; parcels: number | null }) {
  const tab = (active: boolean) =>
    cx(
      "spring flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-5 text-[14.5px] font-semibold sm:flex-none",
      active ? "bg-surface text-ink shadow-card" : "text-muted hover:bg-hover hover:text-ink",
    );
  return (
    <nav aria-label="Tables or parcels" className="mb-6 flex w-full gap-1 rounded-2xl border border-line bg-raised p-1 sm:w-fit">
      <Link href="/tables" aria-current={on === "tables" ? "page" : undefined} className={tab(on === "tables")}>
        Tables
      </Link>
      <Link href="/parcels" aria-current={on === "parcels" ? "page" : undefined} className={tab(on === "parcels")}>
        <ParcelIcon /> Parcels
        {parcels !== null && parcels > 0 && (
          <span className="tnum rounded-full bg-[#0d9488] px-2 py-0.5 text-[12px] text-white">{parcels}</span>
        )}
      </Link>
    </nav>
  );
}
