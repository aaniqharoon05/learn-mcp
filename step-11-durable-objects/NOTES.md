https://learn-mcp-step-11.aibusiness291.workers.dev/mcp

## What I built

- `src/user-state.ts` — `UserState extends DurableObject<Env>`, one SQLite-backed object per signed-in user inside their company, named `org:<orgId>:user:<userId>` with the step 7 `tenantObjectName` helper. It holds one draft order (`draft_id`, `customer_id`, `items`, `updated_at_ms`), one rate-limit window (`window_start_ms`, `count`) and a `submitted_order` record for idempotent retries. `getUserState(env.USER_STATE, actor)` addresses the object from the verified tenant context, never from tool input. `checkAndConsumeWrite()` checks and increments inside the object's single-threaded turn (20 writes / 60 seconds). `alarm()` clears a draft untouched for 24 hours (`DRAFT_TTL_MS`), and `clearDraft()` / `clearDraftIfUnchanged()` delete the alarm.
- `cloudflare.config.ts` + `src/index.ts` — added `UserState: exports.durableObject({ storage: "sqlite" })` to `worker.exports`, a typed `USER_STATE` binding via `bindings.durableObject(...)`, and re-exported `UserState` from the Worker entry module. `/mcp` still uses the stateless `createMcpHandler(() => createServer(auth, origin))` with a fresh `McpServer` per request — the Durable Object holds application state, not an MCP session.
- `src/draft-tools.ts` — `add_to_draft`, `view_draft`, `clear_draft` and `submit_draft`, all Zod 4 `.strict()` schemas with correct annotations (`view_draft` read-only, `clear_draft` destructive + idempotent). `submit_draft` validates the draft against `createOrderInput`, calls the shared Neon writer, records the saved order and clears the draft only after the order is saved, so a retry after a partial failure cannot create a duplicate.
- `src/business-tools.ts` — extracted the `create_order` Neon transaction into `createOrderRecord(actor, input)` so `create_order` and `submit_draft` share the same customer/product checks and list prices.
- `src/rate-limit.ts` — `checkWriteRateLimit(actor)` runs first in all 9 write tools (`add_to_draft`, `clear_draft`, `submit_draft`, `create_order`, `add_policy_document`, `update_company_playbook`, `update_company_settings`, `invite_member`, `remove_member`). When exceeded it returns a private, recoverable error naming the 20/minute limit, the wait in seconds and the retry time. Read-only tools do not consume a token.
- Tests: `test/user-state.test.ts` (same `userId` in two companies gets separate objects and drafts), `test/draft-tools.test.ts` (multi-call draft flow, validation, failure/retry safety, annotations), `test/rate-limit.test.ts` (20 truly simultaneous RPCs, 25 truly simultaneous `add_to_draft` tool calls → 20 pass / 5 denied, cross-company counter isolation, window refill), `test/user-state-alarm.test.ts` (24-hour expiry, early alarm reschedule, alarm cancellation).

## Deploy and verification

- Deployed `learn-mcp-step-11`, version `d8aa1e1b-ee52-47dd-836d-63c5387e9396`, on 2026-12-30; `cf deploy` reported `Created: UserState` and binding `env.USER_STATE (UserState, defined in learn-mcp-step-11)`.
- `npx cf durable-objects namespaces list` showed `learn-mcp-step-11_UserState` (`class: UserState`, `use_sqlite: true`, id `4f4cc3ebaf884ecbb708c39061f3c1d1`).
- Seeded the newly created `aaniq123 personal company` (`UC2WJYel6vcpIBa8Ta96vQi9WYqsnOwN`) in Neon with `npm run db:seed-company -- UC2WJYel6vcpIBa8Ta96vQi9WYqsnOwN` (4 customers, 4 products, 11 orders copied from demo; Company A and Company B already had bulk data). `.dev.vars` `DATABASE_URL` points at the same Neon database as `HYPERDRIVE_SHARED`.
- `npm run typecheck` and `npm test` passed: 10 files, 50 tests.

### Client checks and screenshots

- Screenshots in this folder: `claude-1.png` (`open_order_form` returning real customer/product UUIDs), `claude-2.png` (draft for Bilal Khan, Olive Oil 1L × 5, viewed then submitted as order `SO-020e2091-e8b0-4e3f-9ec9-5fbc063932c5`, total 70.00), `claude-3.png` and `claude-4.png` (40-call burst, exact rate-limit error and `view_draft` read check), `claude-5.png` (Claude connector showing all 21 tools grouped as interactive, read-only and write/delete).
- Exact Claude rate-limit error: "Rate limit reached: at most 20 write-tool calls per minute for your account. Try again in 6 second(s) (at about 2026-12-31T14:27:52.151Z); retrying sooner will not work. Read-only tools are still available." `view_draft` returned 20 items while writes were blocked.
- ChatGPT screenshots: `chatgpt-1.png` / `chatgpt-2.png` (connected and `open_order_form` UUIDs), `chatgpt-3.png` / `chatgpt-4.png` (Sana Malik, Oat Crackers × 10 draft built over messages and submitted as `SO-94f58ad2-6b1a-46aa-83e4-5a99fc7fdce6`, total 42.50), `chatgpt-5.png` (rate-limit burst: 34 of 40 additions succeeded across two 60-second windows, 6 blocked by the 20/minute limit, and `view_draft` still returned 34 items with read-only confirmation).

## Practice

Practice: 1A 2D 3B 4C 5B 6D 7A 8B 9C 10C 11D 12B 13A 14C 15D

What I learned: Main ne seekha ke Durable Object ek named, single-threaded object hai jiske andar uski apni SQLite storage hoti hai — ek user ka draft order aur exact rate-limit counter `/mcp` handler ko stateless rakhte hue bhi kai messages tak bachte hain, aur alarm 24 ghante baad stale draft khud clear kar deta hai.
What was hard and how I got past it: Sabse mushkil parallel calls mein exact limit lana aur double order se bachna tha. Maine check aur increment ek hi `UserState` RPC mein kiya, object ka naam sirf verified `orgId` aur `userId` se banaya, aur `submit_draft` mein pehle saved order record likh kar draft clear kiya — 25 simultaneous tool calls ke test ne 20 pass aur 5 block prove kiye.
What I will learn next on my own: Step 12 mein main Queues se background bulk imports aur unke messages mein tenant envelope (`orgId`, `userId`, `requestId`) ko safely handle karna seekhna chahta hoon.
