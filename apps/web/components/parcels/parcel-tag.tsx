import { isPrepaid } from "@/lib/place";
import type { Order } from "@/lib/types";
import { cx } from "@/components/ui";

/** A box, wherever a parcel has to be told from a table at a glance. */
export function ParcelIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l8 4.2v9.6L12 21l-8-4.2V7.2L12 3Z" />
      <path d="M4 7.2l8 4.3 8-4.3M12 11.5V21M8 5.1l8 4.3" />
    </svg>
  );
}

/** Teal belongs to parcels: no table status uses it. */
export const PARCEL_LOOK =
  "border-[#0d9488] bg-[#ccfbf1] text-[#115e59] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]";

/** A parcel's heading where tables are listed too. Its name goes under, where there is room. */
export function ParcelName({ order }: { order: Order }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className={cx("flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[13.5px]", PARCEL_LOOK)}>
          <ParcelIcon size={14} /> Parcel #{order.dailyNumber}
        </span>
        {isPrepaid(order) && <PaidTag />}
      </span>
      {order.customerName && <span className="mt-0.5 block text-[14px]">{order.customerName}</span>}
    </>
  );
}

export function PaidTag() {
  return <span className="rounded-full bg-[#065f46] px-2 py-0.5 text-[11px] font-semibold text-white">PAID</span>;
}
