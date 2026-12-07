// Rule-based invoice extraction.
// Runs first, before any Workers AI call, so the free Neuron budget
// is only spent when the rule pass leaves a field uncertain.
// Never invents a value: a field that is not found stays null and is
// listed in missing_fields.

import type { ExtractedInvoice, LineItem } from "./types.ts";

const MONEY = /(-?\d{1,3}(?:,\d{3})*(?:\.\d{2})|-?\d+(?:\.\d{2})?)/;

function moneyAfter(text: string, label: RegExp): number | null {
  const m = text.match(label);
  if (!m) return null;
  const n = m[1].replace(/,/g, "");
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

function textAfter(text: string, label: RegExp): string | null {
  const m = text.match(label);
  if (!m) return null;
  const v = m[1].trim().replace(/\s+/g, " ");
  return v.length > 0 ? v : null;
}

function parseLineItems(text: string): LineItem[] {
  const items: LineItem[] = [];
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // CSV style: description,quantity,unit_price,amount
    if (/^[^,]+,\s*\d+(\.\d+)?,\s*[\d,]+(?:\.\d{1,2})?,\s*[\d,]+(?:\.\d{1,2})?$/.test(line)) {
      const parts = line.split(",").map((p) => p.trim());
      items.push({
        description: parts[0],
        quantity: Number(parts[1]),
        unit_price: Number(parts[2].replace(/,/g, "")),
        amount: Number(parts[3].replace(/,/g, "")),
      });
      continue;
    }
    // Text style: "2 x Widget A - 500.00" or "2 x Widget A 1000.00"
    const m = line.match(/^(\d+(?:\.\d+)?)\s*x\s+(.+?)\s+(?:@\s*[\d,]+\.\d{2}\s+)?(-?[\d,]+\.\d{2})$/i);
    if (m) {
      const amount = Number(m[3].replace(/,/g, ""));
      items.push({
        description: m[2].trim(),
        quantity: Number(m[1]),
        unit_price: null,
        amount: Number.isFinite(amount) ? amount : null,
      });
    }
  }
  return items;
}

// Workers AI toMarkdown returns spreadsheets as Markdown tables, such as
// "| Invoice Number | INV-2026-005 |" and "| Fertilizer Bag | 8 | 900.0 | 7200.0 |".
// The rule extractor reads "Label: value" lines and CSV-style line items,
// so convert table rows into that shape before extraction. Separator rows
// and __EMPTY columns are dropped.
export function normalizeMarkdownTables(text: string): string {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      out.push(line);
      continue;
    }
    const cells = line.split("|").map((c) => c.trim()).filter((c) => c.length > 0 && !/^__EMPTY/.test(c));
    if (cells.length === 0) continue;
    if (cells.every((c) => /^-+$/.test(c))) continue;
    if (cells.length === 2 && /^[A-Za-z ]+$/.test(cells[0])) {
      out.push(`${cells[0]}: ${cells[1]}`);
      continue;
    }
    if (cells.length >= 4 && /^\d+(\.\d+)?$/.test(cells[1]) && /^-?[\d,]+(\.\d+)?$/.test(cells[2]) && /^-?[\d,]+(\.\d+)?$/.test(cells[3])) {
      out.push(`${cells[0]},${cells[1]},${cells[2]},${cells[3]}`);
      continue;
    }
    out.push(cells.join(" "));
  }
  return out.join("\n");
}

export function extractInvoice(text: string): ExtractedInvoice {
  const invoice_number =
    textAfter(text, /invoice\s*(?:no|number|#)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]{2,})/i) || null;
  const invoice_date =
    textAfter(text, /invoice\s*date\s*[:#]?\s*(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}|\d{2}-[A-Za-z]{3}-\d{4})/i) || null;
  const supplier_name =
    textAfter(text, /supplier\s*[:#]?\s*(.+)/i) ||
    textAfter(text, /from\s*[:#]?\s*(.+)/i) ||
    null;
  const customer_name =
    textAfter(text, /(?:customer|bill\s*to|billed\s*to)\s*[:#]?\s*(.+)/i) || null;
  const subtotal = moneyAfter(text, /\bsubtotal\b\s*[:#]?\s*(?:BDT|USD|TK|Tk)?\s*\$?\s*(-?[\d,]+\.\d{2}|-?[\d,]+)/i);
  const tax = moneyAfter(text, /(?:tax|VAT)\s*(?:\(\d+%\))?\s*[:#]?\s*(?:BDT|USD|TK|Tk)?\s*\$?\s*(-?[\d,]+\.\d{2}|-?[\d,]+)/i);
  const total = moneyAfter(text, /(?:grand\s*total|total\s*amount|\btotal\b)\s*[:#]?\s*(?:BDT|USD|TK|Tk)?\s*\$?\s*(-?[\d,]+\.\d{2}|-?[\d,]+)/i);
  const currencyRaw = text.match(/\b(BDT|USD|EUR|GBP)\b/);
  const currency = currencyRaw ? currencyRaw[1] : null;
  const line_items = parseLineItems(text);

  const fields: Array<[string, unknown]> = [
    ["invoice_number", invoice_number],
    ["invoice_date", invoice_date],
    ["supplier_name", supplier_name],
    ["customer_name", customer_name],
    ["subtotal", subtotal],
    ["tax", tax],
    ["total", total],
    ["currency", currency],
  ];
  const missing_fields = fields.filter(([, v]) => v === null || v === undefined).map(([k]) => k);
  if (line_items.length === 0) missing_fields.push("line_items");
  const found = fields.filter(([, v]) => v !== null && v !== undefined).length;
  const confidence = Math.round(((found + (line_items.length > 0 ? 1 : 0)) / 9) * 100) / 100;

  return {
    invoice_number,
    invoice_date,
    supplier_name,
    customer_name,
    subtotal,
    tax,
    total,
    currency,
    line_items,
    confidence,
    missing_fields,
  };
}

// Parse a CSV spreadsheet into plain text the extractor can read.
// Each data row becomes "description,quantity,unit_price,amount" when
// the header matches, otherwise the raw row is kept as text.
export function csvToText(csv: string): string {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return "";
  const header = lines[0].toLowerCase();
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /invoice|supplier|customer|description/.test(header)) {
      out.push(line);
      continue;
    }
    out.push(line);
  }
  // Header key/value pairs such as "Invoice Number,INV-2026-001" are
  // rewritten to "Invoice Number: INV-2026-001" for the extractor.
  return out
    .map((line) => {
      const parts = line.split(",");
      if (parts.length === 2 && /^[A-Za-z ]+$/.test(parts[0].trim())) {
        return `${parts[0].trim()}: ${parts[1].trim()}`;
      }
      return line;
    })
    .join("\n");
}

// Minimal XLSX check: a valid XLSX file is a ZIP archive starting PK.
// Full sheet parsing in the Worker is done by Workers AI toMarkdown;
// this guard only rejects files that are not XLSX at all.
export function isValidXlsx(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// Minimal XLS check: a legacy .xls file is an OLE compound document,
// starting D0 CF 11 E0. It is not a ZIP archive, so the XLSX check
// must not be applied to it.
export function isValidXls(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
  );
}

// Minimal TIFF check: little-endian II*\0 or big-endian MM\0*.
export function isValidTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const little = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return little || big;
}

export function isValidPdf(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const head = new TextDecoder().decode(bytes.slice(0, 5));
  return head === "%PDF-";
}

export function isValidPng(bytes: Uint8Array): boolean {
  return (
    bytes.length > 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  );
}

export function isValidJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
