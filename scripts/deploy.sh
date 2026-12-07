#!/bin/bash
# Deploy the Document Intelligence System to Cloudflare.
# Run from the project root. Needs a Wrangler token in the shell
# (wrangler login, or CLOUDFLARE_API_TOKEN set by you). Never put
# the token in this file or commit it.
set -e
cd "$(dirname "$0")/.."

echo "Step 1: create D1 database"
npx wrangler d1 create doc-intelligence-db || true
echo "Copy the database_id above into wrangler.jsonc, then press Enter."
read -r _

echo "Step 2: apply migrations"
npx wrangler d1 migrations apply doc-intelligence-db --remote

echo "Step 3: R2 bucket (enable R2 in the dashboard first)"
npx wrangler r2 bucket create doc-intelligence-files

echo "Step 4: queue"
npx wrangler queues create doc-processing

echo "Step 5: vector index"
npx wrangler vectorize create doc-intelligence-vectors --dimensions=1024 --metric=cosine

echo "Step 6: deploy Worker"
npx wrangler deploy

echo "Step 7: build and deploy frontend"
cd frontend && npm install && npm run build
npx wrangler pages deploy dist --project-name doc-intelligence-web

echo "Deploy done. Check the Worker URL and Pages URL printed above."
