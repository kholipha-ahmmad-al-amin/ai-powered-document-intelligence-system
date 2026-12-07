# AI-Powered Document Intelligence System

A document intelligence system on the Cloudflare free tier. It
accepts PDF, JPG, PNG, TIFF, XLSX, XLS and CSV files, extracts
invoice data, validates it, stores it in D1, indexes it for
keyword and semantic search, and shows it in a React frontend on
Cloudflare Pages.

Live deployment:

- Frontend: https://doc-intelligence-web.pages.dev/
- Worker API: https://doc-intelligence-api.equisaas-doc-intelligence.workers.dev

## Architecture

See ARCHITECTURE.md for the diagram, the request flow and the full
database schema.

## Project layout

- `worker/src/index.ts` - REST API Worker, queue consumer, Workers AI calls
- `worker/src/extract.ts` - rule-based invoice extraction and file guards
- `worker/src/validate.ts` - validation rules, duplicate and total checks
- `worker/src/types.ts` - shared types
- `migrations/0001_init.sql` - D1 schema
- `frontend/` - React + Vite app for Cloudflare Pages
- `tests/extract.test.ts` - automated tests
- `evaluation/` - labeled sample dataset, runner and measured results
- `scripts/deploy.sh` - deploy steps, `scripts/record_walkthrough.sh` - walkthrough recorder

## API

| Method | Route | Purpose |
| --- | --- | --- |
| GET | /api/health | Health check |
| POST | /api/documents | Upload one or more documents |
| GET | /api/documents | List documents, optional ?q= keyword search |
| GET | /api/documents/:id | One document, extracted JSON, validation errors, history |
| PATCH | /api/documents/:id | Manual correction of extracted fields |
| POST | /api/documents/:id/reprocess | Send a failed job to the queue again |
| GET | /api/search?q= | Semantic search with keyword fallback |

Upload limits: 5 MB per file, 5 files per request, 200 documents
in total. These caps keep the demo inside the Cloudflare free tier.

## Free tier limits respected

- Workers: 100,000 requests/day, 10 ms CPU per request, 128 MB memory.
  Uploads only store the file and enqueue a message. Parsing runs in
  the queue consumer, one document at a time.
- Workers AI: 10,000 Neurons/day. Rule-based extraction runs first.
  Workers AI is only called when a required field is missing, using
  the small gpt-oss-20b model. Embeddings use bge-m3.
- Queues: 10,000 operations/day.
- D1: 5M rows read/day, 100,000 rows written/day, 5 GB storage.
- R2: 10 GB storage, free egress. Bucket `doc-intelligence-files`
  stores uploaded files. The original file is deleted from R2
  automatically once extraction finishes, the extracted text and
  JSON stay in D1, so uploads cannot pile up in the bucket. Failed
  jobs keep their file so Reprocess can retry.
- Vectorize: 30M queried dimensions/month, 5M stored dimensions.

## Local development

```bash
npm install
npm test
npm run eval
npm run build:frontend
npx tsc --noEmit -p tsconfig.json
npx wrangler deploy --dry-run
```

For local Worker development with real bindings, create the resources
first (see Deploy), then run `npx wrangler dev`. The frontend dev
server proxies /api to http://localhost:8787.

## Deploy

Prerequisites: Wrangler logged in with a token that has Workers,
D1, R2, Vectorize, Queues and Workers AI permissions. No secret is
stored in this repo. Set the token only in your shell when you
deploy, never commit it.

```bash
bash scripts/deploy.sh
```

The script runs, in order:

1. `npx wrangler d1 create doc-intelligence-db` - copy the returned
   database_id into wrangler.jsonc
2. `npx wrangler d1 migrations apply doc-intelligence-db --remote`
3. `npx wrangler r2 bucket create doc-intelligence-files`
4. `npx wrangler queues create doc-processing`
5. `npx wrangler vectorize create doc-intelligence-vectors --dimensions=1024 --metric=cosine`
6. `npx wrangler deploy` - deploys the Worker
7. `cd frontend && npm run build && npx wrangler pages deploy dist --project-name doc-intelligence-web`

Before the first Worker deploy, register a workers.dev subdomain
for the account, for example from the Cloudflare dashboard under
Workers and Pages, or with the Cloudflare API. Wrangler reports
the missing subdomain and stops if it is not set.

## Evaluation

Run `node evaluation/run_evaluation.mjs`. Measured on the 10-sample labeled dataset in
`evaluation/`, see EVALUATION.md for the full report. Summary:

- Field accuracy: 1.00 (all 8 fields correct on every non-corrupt sample)
- Status accuracy: 1.00 (10 of 10 samples got the expected status)
- Completed: 6, needs review: 3, failed: 1
- Average rule-based extraction time: 1 ms per document locally.
  This is the local rule pass only. Workers AI latency and
  toMarkdown time are not included, they run in production.

The binary sample files in `evaluation/samples/` are not committed.
Regenerate them with `python3 evaluation/generate_samples.py`; the
text sidecars, `ground_truth.json` and `results.json` are committed.

## Limitations

- Large PDFs are processed as a single document, not batched into
  10-20 page chunks. A 1000-page production file is a known scaling
  limit; page-batched splitting is future work.
- OCR accuracy on poor scans was not measured live. The reported
  accuracy is rule-based extraction on the 10-sample labeled set,
  and the poor-scan sample in that set has a clean text layer.
- XLSX multi-sheet handling relies on Workers AI toMarkdown and
  is not separately tested.

## License

MIT. See LICENSE.
