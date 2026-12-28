# Orders taken by staff, and bills on the shop's printer

Design and plan in one. Approved by the owner on 2026-12-28, in chat.

**Why:** a shop takes orders by mouth as well as by QR, and hands the customer
paper. Today an owner can do neither from the dashboard: only a scanned phone
can order, and Bill only downloads a PDF.

## What it does

**Order from the Tables tab.** Each active table has *Add order*: search, sizes,
quantities, Place. It joins the table's open order or starts one. The round is
accepted as it is placed, so its KOT prints at once. Owner only: the kitchen
role does not take orders, and there is no manager role.

**Bill prints.** Bill prints on the shop's printer PC when one is ready.
Otherwise the PDF downloads as before, and a PDF button stays either way.

- One PC: it prints there. Several: on the one chosen in Settings, Printing.
  None chosen: PDF, and the board says why.
- Ready means seen in the last two minutes, a printer set, and not reported as
  not responding.
- Bills go through the KOT queue (`order_events.data.bill`), so they get its
  retries, its warnings and its "may be a duplicate" mark. The event names the
  bill and holds no price; the paper is built when the PC claims it.
- To an installed app a bill is a ticket it has not heard of, which it prints
  and lists as "KOT n". It needs no update to work, only to name it properly.
- The kitchen role is not shown bill warnings.

**A bill follows its order.** `generate_bill` returned the first bill for ever,
so dishes added after Bill was tapped were never charged. It now rebuilds the
bill, under the same number, if dishes were added or cancelled since.

## Approaches

1. **Through the KOT queue. Chosen.** Reuses the claim, retry and warning code.
2. The browser's print dialog. No setup, but a dialog on every bill, and the
   shop's thermal printer is usually on another PC.
3. A second queue for bills. Cleaner names, twice the code, and an app update
   before anything prints.

This reverses a non-goal of `2026-12-23-kot-print-app-design.md`: a printer PC
that prints bills can now obtain what is on them, for bills sent to it.

## Tasks

- [ ] 1. `generate_bill` rebuilds a stale bill (migration, `bill-merge.spec.ts`)
- [ ] 2. `POST /businesses/:bid/tables/:tid/orders` (`staff-order.spec.ts`)
- [ ] 3. `encodeKotPaper({ kind: "bill" })`, same layout as the approved slip, Hindi drawn (`kot-tickets.spec.ts`)
- [ ] 4. Bill tickets in the queue: `print_stations.prints_bills`, `POST orders/:id/bill/print`, `PUT stations/:sid/bills` (`bill-print.spec.ts`)
- [ ] 5. Web: order dialog, Bill button, choice in Settings
- [ ] 6. Windows app names a bill
- [ ] 7. Whole flow in a browser against a fake printer
