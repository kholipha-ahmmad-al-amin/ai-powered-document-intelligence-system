// Evaluation runner: runs the rule-based extractor on the labeled
// sample dataset and reports real measured metrics.
// The text layer for each sample is the .txt sidecar written by
// generate_samples.py. In production that text comes from Workers AI
// toMarkdown, which is not called here, so no Neurons are spent and
// no Cloudflare credential is needed for evaluation.
// Run: npm run eval

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extractInvoice, csvToText } from "../worker/src/extract.ts";
import { validateInvoice, statusFor } from "../worker/src/validate.ts";

const root = join(dirname(fileURLToPath(import.meta.url)));
const samplesDir = join(root, "samples");
const truth = JSON.parse(readFileSync(join(root, "ground_truth.json"), "utf-8"));

function fieldScore(expected, actual) {
  if (expected === null || expected === undefined) return actual === null ? 1 : 0;
  if (typeof expected === "number") return actual !== null && Math.abs(actual - expected) < 0.01 ? 1 : 0;
  return actual === expected ? 1 : 0;
}

const fields = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"];
let totalFields = 0;
let correctFields = 0;
let completed = 0;
let needsReview = 0;
let failed = 0;
let statusMatch = 0;
let totalMs = 0;
const perFile = [];
const seen = [];

for (const item of truth) {
  const start = Date.now();
  const textPath = join(samplesDir, item.text_file);
  const filePath = join(samplesDir, item.file);
  const fileExists = existsSync(filePath);
  let status;
  let extracted = null;
  let errors = [];
  if (item.expect === "failed" || !fileExists || !existsSync(textPath) || readFileSync(textPath, "utf-8").trim() === "") {
    status = "failed";
    errors = [{ code: "PROCESSING_FAILED", field: null, message: "No text could be extracted from this document", severity: "error" }];
  } else {
    let text = readFileSync(textPath, "utf-8");
    if (item.file.endsWith(".csv")) text = csvToText(readFileSync(filePath, "utf-8"));
    extracted = extractInvoice(text);
    errors = validateInvoice(extracted, seen);
    status = statusFor(errors);
    if (extracted.invoice_number) {
      seen.push({ invoice_number: extracted.invoice_number, supplier_name: extracted.supplier_name, total: extracted.total });
    }
    for (const f of fields) {
      totalFields += 1;
      correctFields += fieldScore(item[f], extracted[f]);
    }
    if (extracted.line_items.length === item.line_item_count) correctFields += 1;
    totalFields += 1;
  }
  const ms = Date.now() - start;
  totalMs += ms;
  if (status === "completed") completed += 1;
  if (status === "needs_review") needsReview += 1;
  if (status === "failed") failed += 1;
  if (status === item.expect) statusMatch += 1;
  perFile.push({ file: item.file, expect: item.expect, got: status, ms, errors: errors.map((e) => e.code), fields_correct: extracted ? fields.filter((f) => fieldScore(item[f], extracted[f]) === 1).length + "/" + fields.length : "0/" + fields.length });
}

const report = {
  dataset_size: truth.length,
  field_accuracy: totalFields ? Math.round((correctFields / totalFields) * 1000) / 1000 : 0,
  status_accuracy: Math.round((statusMatch / truth.length) * 1000) / 1000,
  success_rate: Math.round((completed / truth.length) * 1000) / 1000,
  needs_review_rate: Math.round((needsReview / truth.length) * 1000) / 1000,
  failure_rate: Math.round((failed / truth.length) * 1000) / 1000,
  completed,
  needs_review: needsReview,
  failed,
  avg_processing_ms: Math.round(totalMs / truth.length),
  total_ms: totalMs,
  per_file: perFile,
};

console.log(JSON.stringify(report, null, 2));
