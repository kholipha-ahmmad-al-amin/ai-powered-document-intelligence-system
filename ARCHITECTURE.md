# Architecture and Database Schema

## System diagram

```
User browser
    |
    v
Cloudflare Pages - React frontend (frontend/)
    |  REST, multipart upload, JSON
    v
Cloudflare Worker - doc-intelligence-api (worker/src/index.ts)
    |  upload: store file, insert D1 row, send queue message
    |  read: D1 queries, keyword search
    |  search: Workers AI embedding, Vectorize query, D1 fallback
    +---> Cloudflare Queues - doc-processing
    |         one message per document
    |         consumer: processDocument()
    |           1. R2 get file, or use the uploaded text fallback
    |           2. Workers AI toMarkdown: PDF, XLSX, CSV, image to text
    |           3. Rule-based extraction (extract.ts)
    |           4. Workers AI second pass only when a required field is missing
    |           5. Validation (validate.ts), duplicate check against D1
    |           6. Save result to D1, log processing_history
    |           7. Workers AI bge-m3 embedding, Vectorize upsert
    +---> D1 - doc-intelligence-db (migrations/0001_init.sql)
    +---> R2 - doc-intelligence-files (files, enabled)
    +---> Workers AI - toMarkdown, gpt-oss-20b, bge-m3
    +---> Vectorize - doc-intelligence-vectors (1024 dimensions, cosine)
```

## Request flow

1. Upload: POST /api/documents with multipart files. The Worker
   checks the file magic bytes (PDF, PNG, JPEG, TIFF, XLSX, XLS),
   stores the file in R2, inserts a D1 row with status
   uploaded, writes a processing_history row, and sends one queue
   message per file. The HTTP request returns at once.
2. Processing: the queue consumer marks the document processing,
   converts the file to text, extracts invoice fields, validates
   them, and saves status completed, needs_review or failed.
3. Review: GET /api/documents/:id returns the extracted JSON,
   validation errors and full history. PATCH corrects fields and
   re-runs validation. POST /reprocess sends a failed job again.
4. Search: GET /api/search?q= embeds the query with bge-m3,
   queries Vectorize, and falls back to D1 keyword search when
   Vectorize or AI is unavailable.

## Why this shape fits the free tier

- Workers have 10 ms CPU per request. No parsing happens in the
  HTTP handler. Parsing happens in the queue consumer, one document
  per message, and waiting on AI, D1 or R2 does not count as CPU.
- Workers AI has 10,000 Neurons per day. The rule pass is free in
  CPU terms and covers clean invoices. The LLM second pass uses the
  small gpt-oss-20b model and only runs when a required field is
  missing, so most documents cost zero Neurons for extraction.
  Embeddings use bge-m3, which is cheap in Neurons per token.
- Large PDFs are processed as a single document. The queue message
  carries page and page_count fields, but the current consumer
  processes one document per message. Splitting a large PDF into
  10-20 page batches and processing one batch per message is
  future work, and a 1000-page production file is a known scaling
  limit for the current design.
- R2 is enabled. The bucket `doc-intelligence-files` exists and
  stores uploaded files. When the R2 binding is absent, the Worker
  stores the uploaded text in D1 and marks storage as d1_fallback
  in history, so no upload is lost.

## Database schema

D1, SQLite dialect. Full SQL in migrations/0001_init.sql.

### documents

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | UUID |
| filename | TEXT | Original upload name |
| mime_type | TEXT | From the upload |
| size_bytes | INTEGER | File size |
| status | TEXT | uploaded, processing, completed, needs_review, failed |
| extracted_text | TEXT | Plain text from toMarkdown or CSV |
| extracted_json | TEXT | JSON of ExtractedInvoice |
| validation_errors | TEXT | JSON array of ValidationError |
| invoice_number | TEXT | Indexed, for duplicate checks |
| supplier_name | TEXT | Indexed, for duplicate checks |
| total | REAL | For duplicate checks and search |
| created_at | TEXT | ISO timestamp |
| updated_at | TEXT | ISO timestamp |

Indexes: (invoice_number, supplier_name), status, created_at.

### processing_history

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | UUID |
| document_id | TEXT FK | documents.id |
| step | TEXT | uploaded, processing, extracted, corrected, reprocess, failed |
| detail | TEXT | Human readable detail |
| created_at | TEXT | ISO timestamp |

Index: (document_id, created_at).

## Extracted JSON shape

```json
{
  "invoice_number": "INV-2026-001",
  "invoice_date": "2026-11-15",
  "supplier_name": "Dhaka Traders Ltd",
  "customer_name": "Care Guide BD",
  "subtotal": 1500.00,
  "tax": 150.00,
  "total": 1650.00,
  "currency": "BDT",
  "line_items": [
    { "description": "Office Chair", "quantity": 2, "unit_price": null, "amount": 1000.00 }
  ],
  "confidence": 1.0,
  "missing_fields": []
}
```

A field that is not found is null, never invented. confidence is
the share of the 9 tracked fields that were found.

## Validation errors

| Code | Meaning |
| --- | --- |
| MISSING_FIELD | A required field was not found |
| LINE_ITEM_MISMATCH | quantity times unit price does not equal the line amount |
| SUBTOTAL_MISMATCH | Line items do not sum to the subtotal |
| TOTAL_MISMATCH | Subtotal plus tax does not equal the total |
| NEGATIVE_AMOUNT | A line amount or total is negative |
| DUPLICATE_INVOICE | Same invoice number, supplier and total already stored |
| PROCESSING_FAILED | No text could be extracted, or the file is corrupt |
| INVALID_FILE | File magic bytes do not match the extension |

Any error severity record sets status to needs_review. A failed
extraction sets status to failed.
