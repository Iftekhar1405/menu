import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildBillPdf } from "./bill.pdf";
import type { Bill } from "./billing.service";
import { buildReceiptPdf } from "./receipt.pdf";

const BILL: Bill = {
  id: "b1",
  billNumber: 12,
  tableLabel: "5",
  issuedAt: "2026-12-28T14:50:00.000Z",
  currency: "INR",
  taxLabel: "GST",
  pricesIncludeTax: true,
  business: {
    name: "Sharma Dhaba",
    gstin: null,
    logoPath: null,
    addressLine1: null,
    addressLine2: null,
    city: null,
    state: null,
    postalCode: null,
  },
  receiptFooter: null,
  subtotal: "200.00",
  taxTotal: "10.00",
  serviceCharge: "0.00",
  serviceChargeRate: "0",
  roundOff: "0.00",
  total: "210.00",
  paymentMode: null,
  paidAt: null,
  lines: [
    {
      id: "l1",
      name: "नमक",
      variant: null,
      quantity: 2,
      unitPrice: "105.00",
      lineTotal: "210.00",
      taxRate: "5",
      taxAmount: "10.00",
    },
  ],
};

/** Every character an embedded font says it draws, read from its ToUnicode map. */
function drawnCharacters(pdf: Buffer): Set<string> {
  const raw = pdf.toString("latin1");
  const out = new Set<string>();
  for (const m of raw.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
    let text: string;
    try {
      text = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1");
    } catch {
      continue;
    }
    if (!text.includes("beginbfrange")) continue;
    for (const hex of text.matchAll(/<([0-9a-f]{4})>/gi)) {
      out.add(String.fromCharCode(parseInt(hex[1]!, 16)));
    }
  }
  return out;
}

describe.each([
  ["bill", buildBillPdf],
  ["receipt", buildReceiptPdf],
])("the %s PDF", (_name, build) => {
  it("carries letters for the rupee sign and a dish name in Hindi", async () => {
    const drawn = drawnCharacters(await build(BILL, null));
    for (const ch of "₹नमक") expect(drawn).toContain(ch);
  });
});
