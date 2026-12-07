// Validation rules for an extracted invoice.
// Every failure is a structured error, never a silent correction.

import type { ExtractedInvoice, ValidationError } from "./types.ts";

const TOLERANCE = 0.01;

export function validateInvoice(
  inv: ExtractedInvoice,
  knownInvoices: Array<{ invoice_number: string | null; supplier_name: string | null; total: number | null }>
): ValidationError[] {
  const errors: ValidationError[] = [];

  for (const field of inv.missing_fields) {
    errors.push({
      code: "MISSING_FIELD",
      field,
      message: `Missing field: ${field}`,
      severity: "error",
    });
  }

  for (const item of inv.line_items) {
    if (item.amount !== null && item.amount < 0) {
      errors.push({
        code: "NEGATIVE_AMOUNT",
        field: "line_items",
        message: `Negative line amount for ${item.description}`,
        severity: "error",
      });
    }
    if (item.quantity !== null && item.unit_price !== null && item.amount !== null) {
      const expected = Math.round(item.quantity * item.unit_price * 100) / 100;
      if (Math.abs(expected - item.amount) > TOLERANCE) {
        errors.push({
          code: "LINE_ITEM_MISMATCH",
          field: "line_items",
          message: `Line amount for ${item.description} should be ${expected}, found ${item.amount}`,
          severity: "error",
        });
      }
    }
  }

  if (inv.line_items.length > 0 && inv.subtotal !== null) {
    const sum = inv.line_items.reduce((a, it) => a + (it.amount ?? 0), 0);
    if (Math.abs(sum - inv.subtotal) > TOLERANCE) {
      errors.push({
        code: "SUBTOTAL_MISMATCH",
        field: "subtotal",
        message: `Line items sum to ${sum.toFixed(2)}, subtotal is ${inv.subtotal.toFixed(2)}`,
        severity: "error",
      });
    }
  }

  if (inv.subtotal !== null && inv.tax !== null && inv.total !== null) {
    const expected = Math.round((inv.subtotal + inv.tax) * 100) / 100;
    if (Math.abs(expected - inv.total) > TOLERANCE) {
      errors.push({
        code: "TOTAL_MISMATCH",
        field: "total",
        message: `Subtotal plus tax is ${expected.toFixed(2)}, total is ${inv.total.toFixed(2)}`,
        severity: "error",
      });
    }
  }

  if (inv.total !== null && inv.total < 0) {
    errors.push({
      code: "NEGATIVE_AMOUNT",
      field: "total",
      message: "Total amount is negative",
      severity: "error",
    });
  }

  if (inv.invoice_number) {
    const dup = knownInvoices.find(
      (k) =>
        k.invoice_number === inv.invoice_number &&
        k.supplier_name === inv.supplier_name &&
        k.total !== null &&
        inv.total !== null &&
        Math.abs(k.total - inv.total) <= TOLERANCE
    );
    if (dup) {
      errors.push({
        code: "DUPLICATE_INVOICE",
        field: "invoice_number",
        message: `Duplicate invoice ${inv.invoice_number} from ${inv.supplier_name}`,
        severity: "error",
      });
    }
  }

  return errors;
}

export function statusFor(errors: ValidationError[]): "completed" | "needs_review" {
  return errors.some((e) => e.severity === "error") ? "needs_review" : "completed";
}
