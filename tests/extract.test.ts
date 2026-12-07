import test from "node:test";
import assert from "node:assert/strict";
import { extractInvoice, csvToText, normalizeMarkdownTables, isValidPdf, isValidXlsx, isValidXls, isValidTiff } from "../worker/src/extract.ts";
import { validateInvoice } from "../worker/src/validate.ts";

const SAMPLE = `Invoice Number: INV-2026-001
Invoice Date: 2026-11-15
Supplier: Dhaka Traders Ltd
Customer: Care Guide BD
Currency: BDT
2 x Office Chair - 1000.00
1 x Desk Lamp - 500.00
Subtotal: 1500.00
Tax: 150.00
Total: 1650.00`;

test("extracts all fields from a clean invoice", () => {
  const r = extractInvoice(SAMPLE);
  assert.equal(r.invoice_number, "INV-2026-001");
  assert.equal(r.invoice_date, "2026-11-15");
  assert.equal(r.supplier_name, "Dhaka Traders Ltd");
  assert.equal(r.customer_name, "Care Guide BD");
  assert.equal(r.subtotal, 1500);
  assert.equal(r.tax, 150);
  assert.equal(r.total, 1650);
  assert.equal(r.currency, "BDT");
  assert.equal(r.line_items.length, 2);
  assert.equal(r.missing_fields.length, 0);
});

test("never invents a missing field", () => {
  const r = extractInvoice("Invoice Number: INV-2026-009\nSupplier: Rangpur IT\nTotal: 900.00");
  assert.equal(r.tax, null);
  assert.ok(r.missing_fields.includes("tax"));
  assert.ok(r.missing_fields.includes("invoice_date"));
});

test("flags a total mismatch", () => {
  const r = extractInvoice(SAMPLE.replace("Total: 1650.00", "Total: 1700.00"));
  const errors = validateInvoice(r, []);
  assert.ok(errors.some((e) => e.code === "TOTAL_MISMATCH"));
});

test("flags a duplicate invoice", () => {
  const r = extractInvoice(SAMPLE);
  const errors = validateInvoice(r, [{ invoice_number: "INV-2026-001", supplier_name: "Dhaka Traders Ltd", total: 1650 }]);
  assert.ok(errors.some((e) => e.code === "DUPLICATE_INVOICE"));
});

test("flags a subtotal mismatch from line items", () => {
  const r = extractInvoice(SAMPLE.replace("Subtotal: 1500.00", "Subtotal: 1400.00"));
  const errors = validateInvoice(r, []);
  assert.ok(errors.some((e) => e.code === "SUBTOTAL_MISMATCH"));
});

test("CSV text converts header pairs for the extractor", () => {
  const text = csvToText("Invoice Number,INV-2026-005\nSupplier,Rajshahi Agro\nSubtotal,800.00\nTotal,880.00");
  assert.match(text, /Invoice Number: INV-2026-005/);
});

test("file format guards reject bad bytes", () => {
  assert.equal(isValidPdf(new TextEncoder().encode("%PDF-1.7")), true);
  assert.equal(isValidPdf(new TextEncoder().encode("not a pdf")), false);
  assert.equal(isValidXlsx(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])), true);
  assert.equal(isValidXlsx(new Uint8Array([1, 2, 3, 4])), false);
  assert.equal(isValidXls(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), true);
  assert.equal(isValidXls(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])), false);
  assert.equal(isValidTiff(new Uint8Array([0x49, 0x49, 0x2a, 0x00])), true);
  assert.equal(isValidTiff(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a])), true);
  assert.equal(isValidTiff(new Uint8Array([1, 2, 3, 4])), false);
});

test("markdown tables from toMarkdown convert to extractable text", () => {
  const md = `| Invoice Number | INV-2026-005 | __EMPTY | __EMPTY_1 |
|---|---|---|---|
| Supplier | Rajshahi Agro | | |
| Fertilizer Bag | 8 | 900.0 | 7200.0 |
| Subtotal | 9600.0 | | |
| Total | 10560.0 | | |`;
  const r = extractInvoice(normalizeMarkdownTables(md));
  assert.equal(r.invoice_number, "INV-2026-005");
  assert.equal(r.supplier_name, "Rajshahi Agro");
  assert.equal(r.subtotal, 9600);
  assert.equal(r.total, 10560);
  assert.equal(r.line_items.length, 1);
  assert.equal(r.line_items[0].description, "Fertilizer Bag");
});
