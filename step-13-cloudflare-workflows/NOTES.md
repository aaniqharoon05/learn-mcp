# Step 13: Durable Jobs with Cloudflare Workflows — NOTES

Live `/mcp` URL: https://learn-mcp-step-13.aibusiness291.workers.dev/mcp

Cross-client test:
- **Claude** — signed in as `aaniq personal company` (`8mpkQXqNqL9VNWWyBvT5X5s1LxRSW7WJ`): started a report, checked status until `awaiting_approval`, approved it as admin, confirmed published summary (145 orders, 164,489.20 revenue, top product USB-C Hub 7-in-1). Screenshots: `claude.png`, `claude (2).png`, `claude (3).png`, `claude (1).png` (connector overview).
- **ChatGPT** — signed in as `Aaniq AI` (`org-aaniq-ai`): started a report, checked status (`read-orders-page-1`), approved and confirmed published summary (137 orders, 82,585.40 revenue, top product Olive Oil 500g 23). Screenshots: `chatgpt.png`, `chatgpt (2).png`, `chatgpt (3).png`, `chatgpt (4).png`, `chatgpt (1).png` (plugin connection).

## What I built

- `GenerateSalesReportWorkflow` (`src/sales-report.ts`), exported with `exports.workflow` and bound as `env.SALES_REPORT_WORKFLOW` in `cloudflare.config.ts`.
- Named, idempotent steps: `resolve-tenant`, `read-orders-page-1..N` (500 rows/page, keyset cursor), `settle-imports` (`step.sleep`), `compute-and-save-report`, `await-approval` (`step.waitForEvent`, 24-hour timeout), `expire-report`, `verify-authority-and-publish`.
- Three tools in `src/report-tools.ts`: `start_sales_report` (returns a run ID right away, passes the step 7 tenant envelope as Workflow params), `get_report_status` (current step, error, short summary only when finished, company/owner scoped), and `approve_report` (admin only, sends the `report-approved` event).
- `reports` table with RLS in `db/migrations/010_sales_reports.sql`, applied to shared and enterprise Neon databases; `scripts/check-rls.mjs` checks 10 tables.
- Deployed `learn-mcp-step-13` to the `second-account` (`aibusiness291`) Cloudflare profile. Workflow: `learn-mcp-step-13-generate-sales-report`.

## Companies and seed data (for testing)

| Organization | `org_id` | Tier | Admin | Data |
| --- | --- | --- | --- | --- |
| `aaniq personal company` | `8mpkQXqNqL9VNWWyBvT5X5s1LxRSW7WJ` | shared (`HYPERDRIVE_SHARED`) | `qvHw40l4alkh7BCXf9kKbHRj3DS0uTgU` | 190 orders (18 custom Optics/Stationery/Electronics/Textiles + 150 bulk) |
| `Aaniq AI` | `org-aaniq-ai` | shared (`HYPERDRIVE_SHARED`) | `qvHw40l4alkh7BCXf9kKbHRj3DS0uTgU` | 150 bulk orders |


The `demo-stockroom` rows are the bootcamp's demo seed data; the two real companies above are the ones I sign in with.

## Watch runs with cf

```bash
npx cf workflows instances list --workflow-name learn-mcp-step-13-generate-sales-report --profile second-account
npx cf workflows instances get <RUN_ID> --profile second-account
```

## Practice

Practice: 1 A, 2 B, 3 A, 4 B, 5 C, 6 B, 7 D, 8 C, 9 B, 10 B, 11 A, 12 C, 13 D, 14 A, 15 B

## Decision: fixing the rate-limit timing flake in the test suite

**The problem.** `test/rate-limit.test.ts` had a test named "refills the window once it elapses" that called `stub.checkAndConsumeWrite(1, 30)` — a limit of 1 write per 30 milliseconds — three times, with `setTimeout(40)` between the second and third call. It expected: first call `true`, second call `false`, third call `true`.

`src/user-state.ts` implements `checkAndConsumeWrite(limit, windowMs)` using the real `Date.now()` clock and this rule: if `now - windowStart >= windowMs`, the window has elapsed, so reset `count = 0`. That logic is correct and production uses `WRITE_WINDOW_MS = 60_000` (60 seconds), so 35 ms of jitter is irrelevant there.

The conflict was side by side:

| Time | Test expects | Code does | Result |
| --- | --- | --- | --- |
| Call 1 @ 0 ms | `true` | `window_start = 0, count = 1` | match |
| Call 2 @ 12 ms (fast machine) | `false` | `12 - 0 = 12 < 30` → blocked | match |
| Call 2 @ 35 ms (busy machine) | `false` | `35 - 0 = 35 >= 30` → window legitimately refilled → `true` | **failure at line 137** |
| Call 3 after `setTimeout(40)` | `true` | window elapsed → `true` | match |

So the test failed whenever two consecutive Durable Object RPC calls took more than 30 ms — easy to hit when 15 Workers-runtime test files start up together. Both sides were right in their own terms: the test silently assumed "< 30 ms between calls", and the code correctly enforces the 30 ms window. It was a wall-clock timing assumption inside the test, not a rate-limiter bug.

**Why it mattered.** `docs/panaversity-ai-method.md` requires every test to pass before commit ("a 9.8 with one failed test is not ready", "the full run always happens before you commit"), and later steps require "tests pass in CI" (step 17) and "billing tests pass" (step 20). Since every step copies the previous step's code, this 30 ms assertion would travel into steps 14–21 and could turn a green build red at random.

**Options I considered.**
1. Inject the clock (recommended): add an optional `nowMs = Date.now()` parameter to `checkAndConsumeWrite` and pass exact timestamps in the test. Production stays on the real clock; no architecture change; deterministic on any machine.
2. Widen the 30 ms window to ~2 seconds with a longer `setTimeout`: less likely to flake, but still depends on wall-clock time and slows every run.
3. Leave the test unchanged and run that file alone: no runtime risk, but the full suite stays unreliable and blocks the "every test passes" gate.

**Decision.** I chose option 1, using the Clock Injection Pattern (`nowFn` / injected time) as a reference from another implementation without replacing the existing Cloudflare Durable Object architecture. Only two files changed:

- `src/user-state.ts:172-173`: `checkAndConsumeWrite(limit = WRITE_LIMIT, windowMs = WRITE_WINDOW_MS, nowMs = Date.now())` and `const now = nowMs;`. The constructor, SQLite `rate_limit` logic and all other lines are untouched. `src/rate-limit.ts:31` still calls `checkAndConsumeWrite()` with no third argument, so production keeps `Date.now()`.
- `test/rate-limit.test.ts:134-140`: replaced `setTimeout(40)` and the real-clock calls with fixed timestamps `t0 = 1_000_000`, then `t0`, `t0 + 10` (inside the 30 ms window → `false`), and `t0 + 31` (window elapsed → `true`). No sleep, no real clock, no assumption about machine speed.

**Verification.** `npx vitest run test/rate-limit.test.ts` → 4/4; `npx vitest run --maxWorkers=1` → 15 files, 81/81; `npx vitest run --maxWorkers=4` → 15 files, 81/81; `npm run typecheck` clean. The unrelated `clear failed after save` spy warning from `test/draft-tools.test.ts:93` still appears in output but no test fails.

## Reflection

1. What I learned: I learned how long-running tasks can be managed through a Cloudflare Workflow — named durable steps whose results are saved so a crash or redeploy resumes the job instead of restarting it, automatic retries, `step.sleep`, `step.waitForEvent` for approval with a timeout, returning a run ID immediately from the start tool and checking it with a status tool, making each step idempotent, and re-checking the approver's role and the starter's membership in D1 right before publishing.
2. What was hard and how I got past it: the test-suite timing bug in `test/rate-limit.test.ts` — a 30 ms window measured with the real `Date.now()` clock failed under parallel Workers test startup when two RPC calls took longer than 30 ms. I worked out the exact side-by-side conflict (line 137 expected `false`, while the code correctly refilled the window at 35 ms), compared three options, and fixed it by injecting an optional `nowMs = Date.now()` parameter into `checkAndConsumeWrite` and using fixed timestamps `t0`, `t0 + 10`, `t0 + 31` in the test. Production behaviour stayed unchanged, and the whole suite now passes with both `--maxWorkers=1` and `--maxWorkers=4`.
3. What I will learn next on my own: I will study step 14, Long-Running Work with Tasks.
