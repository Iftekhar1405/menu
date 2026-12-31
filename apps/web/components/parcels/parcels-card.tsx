import Link from "next/link";
import type { Order } from "@/lib/types";
import { cx } from "@/components/ui";
import { PARCEL_LOOK, ParcelIcon } from "./parcel-tag";

/** First among the tables, and nothing like one: twice as wide, and teal. */
export function ParcelsCard({ parcels, onNew }: { parcels: Order[] | null; onNew: () => void }) {
  const ready = parcels?.filter((o) => o.status === "ready").length ?? 0;
  const owed = parcels?.filter((o) => o.status === "completed").length ?? 0;
  const open = (parcels?.length ?? 0) - owed;
  const said = [
    open > 0 ? `${open} open` : "None open",
    ready > 0 && `${ready} ready`,
    owed > 0 && `${owed} to collect for`,
  ].filter(Boolean);
  return (
    <section aria-label="Parcels" className={cx("col-span-2 flex flex-col rounded-2xl border-2", PARCEL_LOOK)}>
      <Link
        href="/parcels"
        aria-label="See all parcels"
        className="spring flex min-h-[92px] flex-1 items-start gap-3 rounded-2xl p-3 hover:bg-[rgba(0,0,0,0.04)] dark:hover:bg-[rgba(255,255,255,0.05)]"
      >
        <ParcelIcon size={30} />
        <span>
          <span className="block text-[18px] font-semibold leading-tight">Parcels</span>
          <span className="tnum mt-1 block text-[13px] font-semibold">{parcels === null ? "…" : said.join(" · ")}</span>
        </span>
      </Link>
      <div className="px-2 pb-2">
        <button
          type="button"
          onClick={onNew}
          className="spring h-10 w-full rounded-lg bg-[#0f766e] text-[13.5px] font-semibold text-white hover:bg-[#115e59]"
        >
          + New parcel
        </button>
      </div>
    </section>
  );
}
