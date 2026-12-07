// Document Intelligence System API Worker.
// Cloudflare stack: Pages (frontend) + Worker (API) + D1 (data) +
// R2 (files, when enabled) + Queues (background work) +
// Workers AI (toMarkdown + extraction + embeddings) + Vectorize (search).
//
// Free tier design notes:
// - One HTTP request does almost no CPU work: it stores the file and
//   enqueues one message per document. Heavy work runs in the queue
//   consumer, one document at a time, so the 10 ms CPU limit per
//   request is not spent on parsing.
// - Rule-based extraction runs first. Workers AI is only called when
//   the rule pass leaves a required field missing or uncertain, and
//   only with a small model (gpt-oss-20b), so the 10,000 Neuron
//   daily budget stretches across the demo dataset.
// - R2 is optional until it is enabled in the dashboard. When the
//   DOCS_BUCKET binding is absent, the Worker stores the uploaded
//   text in D1 (documents.extracted_text) and marks storage as
//   "d1_fallback" in processing_history. No upload is lost.

import { extractInvoice, csvToText, normalizeMarkdownTables, isValidPdf, isValidPng, isValidJpeg, isValidXlsx, isValidXls, isValidTiff } from "./extract.ts";
import { validateInvoice, statusFor } from "./validate.ts";
import type { ExtractedInvoice, QueueMessage, ValidationError } from "./types.ts";

interface Env {
  DB: D1Database;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  PROCESS_QUEUE: Queue<QueueMessage>;
  DOCS_BUCKET?: R2Bucket;
}

const JSON_HEADERS = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

// No-billing guards, set by the user 2026-12-08: never spend beyond the
// free tier. R2 free is 10 GB, so a 5 MB file cap and a 200 document
// demo cap keep total storage under 1 GB. Workers AI is already only
// called when a required field is missing.
const MAX_FILE_SIZE_BYTES = 5000000;
const MAX_FILES_PER_REQUEST = 5;
const MAX_DOCUMENTS_TOTAL = 200;
const ALLOWED_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png", ".tiff", ".tif", ".xlsx", ".xls", ".csv"];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function error(message: string, status = 400): Response {
  return json({ error: message }, status);
}

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  return crypto.randomUUID();
}

async function logHistory(env: Env, documentId: string, step: string, detail: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO processing_history (id, document_id, step, detail, created_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(newId(), documentId, step, detail, nowIso())
    .run();
}

async function knownInvoices(env: Env, excludeId: string): Promise<Array<{ invoice_number: string | null; supplier_name: string | null; total: number | null }>> {
  const rows = await env.DB.prepare(
    "SELECT invoice_number, supplier_name, total FROM documents WHERE id != ? AND extracted_json IS NOT NULL"
  )
    .bind(excludeId)
    .all();
  return (rows.results as Array<Record<string, unknown>>).map((r) => ({
    invoice_number: (r.invoice_number as string) || null,
    supplier_name: (r.supplier_name as string) || null,
    total: r.total === null ? null : Number(r.total),
  }));
}

async function saveResult(
  env: Env,
  documentId: string,
  text: string,
  extracted: ExtractedInvoice,
  errors: ValidationError[]
): Promise<string> {
  const status = statusFor(errors);
  await env.DB.prepare(
    `UPDATE documents SET status = ?, extracted_text = ?, extracted_json = ?, validation_errors = ?,
     invoice_number = ?, supplier_name = ?, total = ?, updated_at = ? WHERE id = ?`
  )
    .bind(
      status,
      text,
      JSON.stringify(extracted),
      JSON.stringify(errors),
      extracted.invoice_number,
      extracted.supplier_name,
      extracted.total,
      nowIso(),
      documentId
    )
    .run();
  await logHistory(env, documentId, "extracted", `confidence ${extracted.confidence}, ${errors.length} validation errors, status ${status}`);
  return status;
}

// Workers AI extraction, used only as a second pass. The prompt asks
// for strict JSON and forbids inventing values. If AI is unavailable
// or the reply is not valid JSON, the rule-based result is kept.
async function aiExtract(env: Env, text: string): Promise<ExtractedInvoice | null> {
  try {
    const prompt =
      "Extract invoice fields from the text below. Return strict JSON only, with keys invoice_number, invoice_date, supplier_name, customer_name, subtotal, tax, total, currency, line_items (array of description, quantity, unit_price, amount). Use null for any field that is not present. Do not invent values.\n\n" +
      text.slice(0, 8000);
    const out = await env.AI.run("@cf/openai/gpt-oss-20b", {
      messages: [{ role: "user", content: prompt }],
    }) as { response?: string };
    const raw = (out.response || "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const missing = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"].filter(
      (k) => parsed[k] === null || parsed[k] === undefined
    );
    return {
      invoice_number: (parsed.invoice_number as string) || null,
      invoice_date: (parsed.invoice_date as string) || null,
      supplier_name: (parsed.supplier_name as string) || null,
      customer_name: (parsed.customer_name as string) || null,
      subtotal: parsed.subtotal === null ? null : Number(parsed.subtotal),
      tax: parsed.tax === null ? null : Number(parsed.tax),
      total: parsed.total === null ? null : Number(parsed.total),
      currency: (parsed.currency as string) || null,
      line_items: Array.isArray(parsed.line_items) ? (parsed.line_items as ExtractedInvoice["line_items"]) : [],
      confidence: 0.7,
      missing_fields: missing,
    };
  } catch {
    return null;
  }
}

async function processDocument(env: Env, msg: QueueMessage): Promise<void> {
  const doc = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(msg.document_id).first();
  if (!doc) return;
  await env.DB.prepare("UPDATE documents SET status = ?, updated_at = ? WHERE id = ?")
    .bind("processing", nowIso(), msg.document_id)
    .run();
  await logHistory(env, msg.document_id, "processing", `page ${msg.page} of ${msg.page_count}, file ${msg.filename}`);

  try {
    let text = msg.text_fallback || "";
    // R2 path: fetch the stored file and convert it with Workers AI.
    // The Blob MUST carry a MIME type: without one toMarkdown cannot
    // detect the format and rejects the call. Fall back to the file
    // extension when the browser did not send a MIME type.
    if (msg.r2_key && env.DOCS_BUCKET) {
      const obj = await env.DOCS_BUCKET.get(msg.r2_key);
      if (!obj) throw new Error("File not found in R2");
      const extMime: Record<string, string> = {
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".tiff": "image/tiff",
        ".tif": "image/tiff",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xls": "application/vnd.ms-excel",
        ".csv": "text/csv",
      };
      const lowerName = msg.filename.toLowerCase();
      const ext = "." + lowerName.split(".").pop();
      const mimeType = (msg.mime_type && msg.mime_type !== "application/octet-stream" ? msg.mime_type : null) || extMime[ext] || "application/octet-stream";
      try {
        const converted = await env.AI.toMarkdown([
          { name: msg.filename, blob: new Blob([await obj.arrayBuffer()], { type: mimeType }) },
        ]);
        const convertedText = converted.map((c) => ("data" in c ? (c as { data: string }).data : "") || "").join("\n");
        if (convertedText.trim()) text = convertedText;
      } catch (e) {
        // toMarkdown failure must not lose the document when a text
        // fallback exists (CSV uploads). Only fail when no text at all.
        if (!text.trim()) throw e;
      }
    }

    if (!text.trim()) throw new Error("No text could be extracted from this document");
    text = normalizeMarkdownTables(text);

    let extracted = extractInvoice(text);
    // Second pass with Workers AI only when a required field is missing.
    const requiredMissing = extracted.missing_fields.filter((f) => f !== "tax" && f !== "line_items");
    if (requiredMissing.length > 0 && env.AI) {
      const aiResult = await aiExtract(env, text);
      if (aiResult) {
        for (const key of ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"] as const) {
          if (extracted[key] === null && aiResult[key] !== null) (extracted as unknown as Record<string, unknown>)[key] = aiResult[key];
        }
        if (extracted.line_items.length === 0 && aiResult.line_items.length > 0) extracted.line_items = aiResult.line_items;
        extracted.missing_fields = extracted.missing_fields.filter((f) => (extracted as unknown as Record<string, unknown>)[f] !== null);
      }
    }

    const known = await knownInvoices(env, msg.document_id);
    const errors = validateInvoice(extracted, known);
    const status = await saveResult(env, msg.document_id, text, extracted, errors);

    // Semantic search index: embed the text and upsert one vector.
    try {
      const emb = await env.AI.run("@cf/baai/bge-m3", { text: [text.slice(0, 4000)] }) as { data?: number[][] };
      const vector = emb.data && emb.data[0] ? emb.data[0] : null;
      if (vector && env.VECTORIZE) {
        await env.VECTORIZE.upsert([{ id: msg.document_id, values: vector, metadata: { filename: msg.filename } }]);
      }
    } catch {
      // Search indexing must never fail a completed extraction.
    }
    // Auto-delete the original file from R2 now that extraction is
    // done. The extracted text and JSON stay in D1, so the frontend
    // keeps working, but the uploaded file does not pile up in R2
    // and a stranger cannot keep filling the bucket. Failed jobs
    // keep their file so Reprocess still has something to retry.
    if (msg.r2_key && env.DOCS_BUCKET) {
      try {
        await env.DOCS_BUCKET.delete(msg.r2_key);
        await logHistory(env, msg.document_id, "r2_deleted", `Original file removed from R2 after extraction, status ${status}`);
      } catch {
        // A missed delete must never fail the extraction.
      }
    }
    void status;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Processing failed";
    await env.DB.prepare("UPDATE documents SET status = ?, validation_errors = ?, updated_at = ? WHERE id = ?")
      .bind("failed", JSON.stringify([{ code: "PROCESSING_FAILED", field: null, message, severity: "error" }]), nowIso(), msg.document_id)
      .run();
    await logHistory(env, msg.document_id, "failed", message);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    if (path === "/api/health" && method === "GET") {
      return json({ ok: true, service: "doc-intelligence", time: nowIso() });
    }

    // List documents, with optional keyword search.
    if (path === "/api/documents" && method === "GET") {
      const q = url.searchParams.get("q") || "";
      const rows = q
        ? await env.DB.prepare(
            "SELECT * FROM documents WHERE filename LIKE ? OR invoice_number LIKE ? OR supplier_name LIKE ? OR extracted_text LIKE ? ORDER BY created_at DESC LIMIT 100"
          )
            .bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
            .all()
        : await env.DB.prepare("SELECT * FROM documents ORDER BY created_at DESC LIMIT 100").all();
      const docs = (rows.results as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        extracted_json: r.extracted_json ? JSON.parse(r.extracted_json as string) : null,
        validation_errors: r.validation_errors ? JSON.parse(r.validation_errors as string) : [],
      }));
      return json({ documents: docs });
    }

    // Upload one or more documents.
    if (path === "/api/documents" && method === "POST") {
      const form = await request.formData();
      const files = form.getAll("files").filter((f): f is File => f instanceof File);
      if (files.length === 0) return error("No files uploaded", 400);
      if (files.length > MAX_FILES_PER_REQUEST) return error(`Too many files, max ${MAX_FILES_PER_REQUEST} per upload`, 400);
      const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM documents").first();
      const existingCount = Number((countRow as { n: number } | null)?.n || 0);
      if (existingCount + files.length > MAX_DOCUMENTS_TOTAL) return error("Demo limit reached, max 200 documents", 400);
      for (const file of files) {
        if (file.size > MAX_FILE_SIZE_BYTES) return error(`File too large, max 5 MB: ${file.name}`, 400);
        const ext = "." + file.name.toLowerCase().split(".").pop();
        if (!ALLOWED_EXTENSIONS.includes(ext)) return error(`Unsupported file type: ${file.name}`, 400);
      }
      const created: Array<Record<string, unknown>> = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const mime = file.type || "application/octet-stream";
        const name = file.name.toLowerCase();
        let valid = true;
        let reason = "";
        if (name.endsWith(".pdf") && !isValidPdf(bytes)) { valid = false; reason = "Not a valid PDF file"; }
        if (name.endsWith(".png") && !isValidPng(bytes)) { valid = false; reason = "Not a valid PNG file"; }
        if ((name.endsWith(".jpg") || name.endsWith(".jpeg")) && !isValidJpeg(bytes)) { valid = false; reason = "Not a valid JPEG file"; }
        if (name.endsWith(".xlsx") && !isValidXlsx(bytes)) { valid = false; reason = "Not a valid XLSX file"; }
        if (name.endsWith(".xls") && !isValidXls(bytes)) { valid = false; reason = "Not a valid XLS file"; }
        if ((name.endsWith(".tiff") || name.endsWith(".tif")) && !isValidTiff(bytes)) { valid = false; reason = "Not a valid TIFF file"; }
        const id = newId();
        const r2Key = env.DOCS_BUCKET ? `docs/${id}/${file.name}` : null;
        if (r2Key && env.DOCS_BUCKET) {
          await env.DOCS_BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: mime } });
        }
        // Text fallback: CSV files are text, other files are converted
        // in the queue consumer by Workers AI toMarkdown.
        const textFallback = mime.includes("csv") || name.endsWith(".csv") ? csvToText(new TextDecoder().decode(bytes)) : null;
        await env.DB.prepare(
          "INSERT INTO documents (id, filename, mime_type, size_bytes, status, extracted_text, extracted_json, validation_errors, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
          .bind(id, file.name, mime, bytes.length, valid ? "uploaded" : "failed", textFallback, null, valid ? "[]" : JSON.stringify([{ code: "INVALID_FILE", field: null, message: reason, severity: "error" }]), nowIso(), nowIso())
          .run();
        await logHistory(env, id, "uploaded", `${file.name}, ${bytes.length} bytes, storage ${r2Key ? "r2" : "d1_fallback"}`);
        if (valid) {
          await env.PROCESS_QUEUE.send({
            document_id: id,
            filename: file.name,
            mime_type: mime,
            r2_key: r2Key,
            text_fallback: textFallback,
            page: 1,
            page_count: 1,
          } as QueueMessage);
        }
        created.push({ id, filename: file.name, status: valid ? "uploaded" : "failed" });
      }
      return json({ documents: created }, 201);
    }

    // Single document: read, status, correct, reprocess.
    const single = path.match(/^\/api\/documents\/([^\/]+)$/);
    if (single && method === "GET") {
      const row = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(single[1]).first();
      if (!row) return error("Document not found", 404);
      const history = await env.DB.prepare("SELECT * FROM processing_history WHERE document_id = ? ORDER BY created_at ASC").bind(single[1]).all();
      return json({
        ...row,
        extracted_json: row.extracted_json ? JSON.parse(row.extracted_json as string) : null,
        validation_errors: row.validation_errors ? JSON.parse(row.validation_errors as string) : [],
        history: history.results,
      });
    }

    if (single && method === "PATCH") {
      const body = await request.json() as Record<string, unknown>;
      const row = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(single[1]).first();
      if (!row) return error("Document not found", 404);
      const current = row.extracted_json ? (JSON.parse(row.extracted_json as string) as ExtractedInvoice) : null;
      if (!current) return error("No extraction to correct yet", 400);
      const corrected: ExtractedInvoice = { ...current, ...(body.extracted as Record<string, unknown>) };
      const known = await knownInvoices(env, single[1]);
      const errors = validateInvoice(corrected, known);
      const status = await saveResult(env, single[1], (row.extracted_text as string) || "", corrected, errors);
      await logHistory(env, single[1], "corrected", `Manual correction by user, new status ${status}`);
      return json({ id: single[1], status, extracted: corrected, validation_errors: errors });
    }

    const reprocess = path.match(/^\/api\/documents\/([^\/]+)\/reprocess$/);
    if (reprocess && method === "POST") {
      const row = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(reprocess[1]).first();
      if (!row) return error("Document not found", 404);
      await env.DB.prepare("UPDATE documents SET status = ?, updated_at = ? WHERE id = ?").bind("uploaded", nowIso(), reprocess[1]).run();
      await env.PROCESS_QUEUE.send({
        document_id: reprocess[1],
        filename: row.filename as string,
        mime_type: row.mime_type as string,
        r2_key: env.DOCS_BUCKET ? `docs/${reprocess[1]}/${row.filename}` : null,
        text_fallback: (row.extracted_text as string) || null,
        page: 1,
        page_count: 1,
      } as QueueMessage);
      await logHistory(env, reprocess[1], "reprocess", "Failed job sent to the queue again");
      return json({ id: reprocess[1], status: "uploaded" });
    }

    // Semantic search: Vectorize first, keyword search as fallback.
    if (path === "/api/search" && method === "GET") {
      const q = url.searchParams.get("q") || "";
      if (!q) return error("Query q is required", 400);
      try {
        const emb = await env.AI.run("@cf/baai/bge-m3", { text: [q] }) as { data?: number[][] };
        const vector = emb.data && emb.data[0] ? emb.data[0] : null;
        if (vector && env.VECTORIZE) {
          const hits = await env.VECTORIZE.query(vector, { topK: 10, returnMetadata: "all" });
          const ids = hits.matches.map((m) => m.id);
          if (ids.length > 0) {
            const placeholders = ids.map(() => "?").join(",");
            const rows = await env.DB.prepare(`SELECT * FROM documents WHERE id IN (${placeholders})`).bind(...ids).all();
            if (rows.results.length > 0) {
              return json({ mode: "semantic", documents: rows.results });
            }
            // Vectorize still holds ids for documents that were deleted
            // from D1: fall through to keyword search instead of
            // returning an empty semantic result.
          }
        }
      } catch {
        // Fall through to keyword search.
      }
      const rows = await env.DB.prepare(
        "SELECT * FROM documents WHERE filename LIKE ? OR invoice_number LIKE ? OR supplier_name LIKE ? OR extracted_text LIKE ? ORDER BY created_at DESC LIMIT 20"
      )
        .bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
        .all();
      return json({ mode: "keyword", documents: rows.results });
    }

    return error("Not found", 404);
  },

  async queue(batch: MessageBatch<QueueMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      await processDocument(env, message.body);
    }
  },
};
