import { encodeKotPaper, type BillFormat, type KotFormat, type KotPaper, type PaperWidth } from "@menu/shared";

export const BILL_CHOICES: { id: BillFormat; name: string; about: string }[] = [
  { id: "classic", name: "Classic", about: "The original. Prints fastest." },
  { id: "itemised", name: "Itemised", about: "Price, quantity and amount in columns." },
  { id: "compact", name: "Compact", about: "Small type and one line an item, to save paper." },
  { id: "bold", name: "Bold total", about: "Large table and token, and a total nobody misses." },
];
export const KOT_CHOICES: { id: KotFormat; name: string; about: string }[] = [
  { id: "classic", name: "Classic", about: "The original. Prints fastest." },
  { id: "ticket", name: "Ticket", about: "Your name on top, items and quantity in columns." },
  { id: "large", name: "Large", about: "Big table number and dishes, to read from a distance." },
  { id: "compact", name: "Compact", about: "The essentials, to save paper." },
];

const AT = "2026-12-31T17:04:00.000Z";

export function samples(shop: { name: string; addressLines: string[] }): { bill: KotPaper; kot: KotPaper } {
  return {
    bill: {
      kind: "bill",
      label: "none",
      bill: {
        kind: "bill",
        businessName: shop.name,
        addressLines: shop.addressLines,
        gstin: null,
        billNumber: 24,
        tableLabel: "1",
        token: 8,
        issuedAt: AT,
        taxLine: null,
        subtotal: "450.00",
        taxTotal: "0.00",
        serviceCharge: "0.00",
        serviceChargeRate: "0",
        roundOff: "0.00",
        total: "450.00",
        receiptFooter: "Thank you! Visit again",
        paymentMode: "cash",
        lines: [
          { name: "Paneer Chilli", variant: null, quantity: 1, unitPrice: "180.00", lineTotal: "180.00" },
          { name: "Chicken Dum Biryani", variant: "Half", quantity: 1, unitPrice: "150.00", lineTotal: "150.00" },
          { name: "Hot Coffee", variant: null, quantity: 3, unitPrice: "40.00", lineTotal: "120.00" },
        ],
      },
    },
    kot: {
      kind: "kot",
      label: "none",
      cancelled: [],
      contents: {
        token: 8,
        tableLabel: "1",
        kotNumber: 31,
        seq: 1,
        isRunning: false,
        note: null,
        at: AT,
        items: [
          { name: "Paneer Chilli", variant: null, quantity: 1, note: "less spicy" },
          { name: "Chicken Dum Biryani", variant: "Half", quantity: 1 },
          { name: "Hot Coffee", variant: null, quantity: 3 },
        ],
      },
    },
  };
}

/** The lines of a classic slip: the real one, with the printer's commands taken out. */
export function classicLines(p: KotPaper, width: PaperWidth): string[] {
  const bytes = encodeKotPaper(p, width);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    // ESC @ is two bytes, GS V A 0 is four, and the rest that it uses three.
    if (b === 0x1b) i += bytes[i + 1] === 0x40 ? 1 : 2;
    else if (b === 0x1d) i += bytes[i + 1] === 0x56 ? 3 : 2;
    else out += String.fromCharCode(b);
  }
  return out.trimEnd().split("\n");
}
