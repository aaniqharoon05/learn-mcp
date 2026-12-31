# Step 12 notes: Background Work with Queues

Live server: https://learn-mcp-step-12.aibusiness291.workers.dev/mcp
Route: On my own
Hours: in class ___ · at home ___ · total ___
Defence video: —

## What I built and how to run it

Added `bulk_import_orders` and `get_import_status` to the same Worker that serves `/mcp`, plus a `queue()` consumer for the import queue and its dead-letter queue.

- `src/imports.ts` — CSV parsing and header/size checks, Zod message schemas, `bulk_import_orders` (admin-only, write-rate-limited, 50-row messages wrapped in the step 7 tenant envelope) and `get_import_status` (starter-only, capped at 10 failed-row examples).
- `src/import-consumer.ts` — validates rows, re-checks live membership and role in D1, re-checks the import's company and starter, claims `(org_id, import_id, row_number)` inside one `forTenant` transaction so redelivery is idempotent, and records per-row failures. The DLQ consumer marks dead-lettered rows failed so the import finishes.
- `db/migrations/008_order_imports.sql`, `009_import_row_processing.sql` — `imports` and `import_rows` with `FORCE ROW LEVEL SECURITY` and connector grants. Applied to both step-12 Neon branches with `npm run db:migrate`.
- Queues on the `second-account` profile: `learn-mcp-step-12-order-imports` (`451afbd71db240de880f9e0195cd6d88`) and `learn-mcp-step-12-order-imports-dlq` (`b240f0bf43004f0495bda13e019bb07f`).

Commands: `npm run typecheck`, `npm test` (66 tests), `npm run db:migrate`, `npm run db:seed-bulk -- <org-id> 200 shared`, `npm run deploy -- --profile second-account`. Metrics: `npx cf queues metrics get <queue-id> --profile second-account`.

Live version: `98732ab8-6f32-4ee6-9160-f9b8eab43615` (SQL placeholder fix plus bulk-query optimization: one 50-row message now uses ~8 Neon statements instead of ~250; `maxBatchSize: 1`, `maxConcurrency: 6`). Seeded company: `TgWOxWtqA5JhjPJeWDu4YtFmdnTzJUka`.

## My decisions

jb initally error aaya tou mne cf logs open krwae

## Tenant isolation and authority at run time

Every queue message carries `tenantEnvelope(actor)` (`orgId`, `userId`, `requestId`). The consumer resolves the company's database route and the starter's live role from D1, checks the `imports` row under RLS, and refuses the import if the starter was removed or demoted.

Server-level checks run and passing:
- `npm test` — 67 tests, including `test/tenancy/cross-tenant.test.ts`, tenant-scoped SQL assertions, a tampered-envelope test (company B's envelope on company A's import is acked with 0 orders written), and `test/import-consumer.test.ts`'s "refuses the import when the starter was demoted mid-run" (status `refused`, 0 orders).
- `npm run db:check-rls` — live Neon check with the `NOBYPASSRLS` connector role across 9 tables (including `imports` and `import_rows`): cross-tenant reads and writes blocked, unfiltered queries empty, missing tenant fails closed; all rows rolled back.

Live mid-import member-removal test (passed): paused delivery on `learn-mcp-step-12-order-imports`, started import `08b3f538-7a89-4abf-abea-1292ebaa3e96` (10 rows, `AUTH-0001..AUTH-0010`) from Claude, removed the starter's `member` row in D1, unpaused delivery, then restored membership. `get_import_status` reported `status: "refused"`, `rowsDone: 0`, `rowsFailed: 0`, reason `"The user who started this import is no longer a company admin."`; `list_orders` showed 0 `AUTH-%` orders. Screenshot: `mid-impot-removal.png`.

## Client checks and screenshots

- Claude (claude.ai / Claude Desktop): started a 7-row `SO-IMP-*` CSV with `bulk_import_orders` and polled `get_import_status` until finished — 2 rows succeeded, 5 failed, `completed_with_errors`; `list_orders` confirmed `SO-IMP-001` and `SO-IMP-002` (26.30 and 13.15). Claude listed the 5 failed rows with inferred reasons. Earlier runs stayed `queued` because of the SQL placeholder bug; after the fix and redeploy they finished, and the DLQ consumer had already moved those earlier imports to `completed_with_errors`.
- ChatGPT (custom MCP server, `https://learn-mcp-step-12.aibusiness291.workers.dev/mcp`, sign-in required): started the fresh 7-row `CGPT-IMP-*` CSV — 7 rows submitted, 2 imported, 5 failed, `completed_with_errors`, 0 failures omitted. Failure reasons reported by Stockroom: invalid ISO date, unknown customer email, unknown product name, quantity above 10,000, duplicate order ID. `list_orders` confirmed `CGPT-IMP-001` and `CGPT-IMP-002`.
- Screenshots committed in this folder: `claude.png` (finished status, failed rows and order verification), `chatgpt.png` (failed-row reasons and order verification), `mid-impot-removal.png` (live authority test: `refused` import and 0 `AUTH-%` orders). Also kept: `claude (3).png` (import started with ID), `chatgpt (2).png` (import results summary), `chatgpt-connector.png` (custom connector settings).

## Practice

Practice: 1 B, 2 B, 3 B, 4 C, 5 C, 6 C, 7 C, 8 A, 9 D, 10 B, 11 A, 12 D, 13 A, 14 B, 15 C

## Reflection

- What I learned: mne seekha ke queues kia hota he , batching , atleast once delivery , DLQ ,producer , consumer
- What was hard, and how I got past it: claude or chatgpt dono me queues stuck hogae sql bug ki waja se unka fix cf logs se dhonda aur postgres bind error ko fix kr ke redeploy kia
- What I will learn next on my own: step 13 cloud workflow seekhonga
