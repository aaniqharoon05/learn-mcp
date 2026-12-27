Live MCP URL: https://learn-mcp-step-08.aaniq-mcp.workers.dev/mcp

## Done when

Stockroom's sales server searches by meaning inside Neon with pgvector under the same forced row-level security as every other business table, cites the document and line for every answer, abstains when nothing is close enough, and measures retrieval in CI.

## What I built

- Migration `db/migrations/006_pgvector_policy_passages.sql`: enables `vector`, creates `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`), adds `description`, `product_code` and `description_embedding` to `products`, builds HNSW and full-text indexes, forces row-level security with `tenant_isolation` policies, and grants rights to `stockroom_connector` (`NOBYPASSRLS`).
- `src/embeddings.ts`: calls `@cf/baai/bge-m3` through the `AI` binding and fails unless every vector has 1,024 numbers; a deterministic test embedder keeps unit tests and CI offline (`AP_EMBEDDINGS=test`).
- `scripts/policies.mjs` + `npm run embed`: numbered policy rules for `demo-stockroom` (10% discount, 30-day returns, net-30) and `company-b` (5% discount, 45-day returns, net-45), split one passage per rule and embedded for each company; product descriptions embedded too.
- `search_sales_policy` (read-only): embeds the question with the same model, searches only the signed-in company's passages inside `forTenant`, returns up to three passages with document, line and similarity, and abstains below the 0.5 similarity threshold.
- `find_products` (read-only): semantic and product-code search over the company's product descriptions.
- `add_policy_document` (admin only): splits a new document into one passage per rule, embeds through the `AI` binding, and replaces the previous document version in one transaction.
- `evals/retrieval.json` (12 questions, 6 per company), `scripts/eval-retrieval.mjs`, and `.github/workflows/step-08-retrieval.yml` running typecheck, embed and eval on every push.
- Step-07 auth alignment kept: `requireEmailVerification: true`, console dev verification link, and `/verify-email` page wired to Better Auth's `GET /api/auth/verify-email?token=...` so opening the link verifies the email without manual D1 edits.

## Deployment and test results

- Worker `learn-mcp-step-08` deployed with `cf deploy`; `/sign-in`, `/verify-email`, `/select-company` return 200 and `/mcp` returns 401 without a token.
- `npm run typecheck` (`cf workers types && tsc`): pass.
- `npm run eval:retrieval` with real `bge-m3` and threshold `0.5`: **Found in top three: 10/10**, **Correct abstentions: 2/2**.
- CI (`step-08-retrieval.yml`): `AP_EMBEDDINGS=test`, `RETRIEVAL_THRESHOLD=0.3`.
- Neon migrations 001–006 applied to both shared and enterprise databases; `demo-stockroom` and `company-b` each have 6 policy passages.
- All Hyperdrive configs on this account have query caching disabled (`caching.disabled: true`), including `learn-mcp-step-07-shared` which was turned off.
- Test accounts in step-08 D1: `demostockroom@gmail.com` (`admin` of `demo-stockroom`, `emailVerified = 1`) and `companyb@gmail.com` (`admin` of `company-b`, `emailVerified = 1`).

## Tenant isolation

- `policy_documents` and `policy_passages` carry `org_id`, are under `ENABLE` + `FORCE ROW LEVEL SECURITY`, and use `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)` with `stockroom_connector` having no `BYPASSRLS`.
- `test/query-scope.test.ts` proves `policySearchSql` and `productSearchSql` bind `org_id` to the verified actor and fail when a query is unscoped, uses another company's ID, or runs outside `forTenant()`. `test/tenancy/cross-tenant.test.ts` covers shared/enterprise routing, forged company switches, and removal/demotion.
- `demo-stockroom` routes to `HYPERDRIVE_SHARED`; `company-b` routes to `HYPERDRIVE_ENTERPRISE`. The same question returns each company's own rule (10% vs 5%, 30 vs 45 days, net-30 vs net-45), and the off-topic travel-expenses question abstains for both.

## Client checks

- **Claude:** connected with `demostockroom@gmail.com`, consent bound to `demo-stockroom`; Worker logs show `tools/call` for `search_sales_policy`, `find_products` and `list_my_companies` all returning 200.
- **ChatGPT:** connected with `companyb@gmail.com`, consent bound to `company-b`; Worker logs show OAuth token 200, `server/discover` 200 and `tools/list` 200. A `tools/call` from ChatGPT is still pending: enable the custom connector in the chat and invoke `search_sales_policy` explicitly to complete the ChatGPT screenshot.
- Screenshots `claude.png` and `chatgpt.png` (cited answer + abstention in each client) are still to be captured and committed in this folder; the earlier `claude (1).png` / `chatgpt (1).png` files are carried over from step 07.

## Practice

Practice: 1A 2D 3B 4C 5B 6A 7D 8B 9C 10D 11D 12C 13C 14A 15A

## Project defence

Pending: up to five minutes covering that the app works, one tool end to end, one tenant-isolation decision, and one change I made; add the recording link here once recorded (see SUBMITTING.md §10).

## Submission checklist notes

- Fork synced and step code pushed in GitHub Desktop; tag `step-08-done` after the remaining evidence is added.
- No secrets committed (`.dev.vars.example` and `.env.example` only).
- Pending before tagging: ChatGPT `tools/call` + `chatgpt.png`, `claude.png`, project defence link.

## Reflection

What I learned: maine pgvector, embeddings, cosine distance aur threshold ke saath tenant-scoped semantic search banana seekha, aur kaise har answer ko document aur line se cite karna aur close na milne par abstain karna hai.
What was hard and how I got past it: sab se mushkil hissa tha do alag companies ke verified users, OAuth tokens aur Neon data ko ek hi deployed server me align karna; maine D1 membership/tenant rows check karke, Better Auth ke verification token se UX verify karke, aur eval:retrieval (10/10, 2/2) se proof le kar isko hal kiya.
What I will learn next on my own: main aglay step me React widgets ke saath MCP Apps generative UI banana aur payloads ko host theming ke saath chhota rakhna seekhunga.
