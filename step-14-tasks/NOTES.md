# Step 14 notes: Long-Running Work with Tasks

Live server: https://learn-mcp-step-14.aibusiness291.workers.dev/mcp
Route: On my own
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

Step 14 puts the MCP Tasks extension (`io.modelcontextprotocol/tasks`) on top of the step 13 `GenerateSalesReportWorkflow`. `generate_sales_report` starts a Workflow instance and returns a flat `CreateTaskResult` handle right away; the handle is the Workflow instance ID, with a tenant-scoped `reports` row as the ownership ledger and the durable record of progress and the saved summary. `tasks/get` maps Workflow + `reports` status onto `working`, `input_required`, `completed`, `failed` and `cancelled`, returning the saved report summary as the `CallToolResult` in `result` when complete. `tasks/cancel` terminates the Workflow instance. For a report over 12 months (`months > 12`), the server counts orders in the window, saves `{ months, orderCount }` in `reports.confirmation_meta`, and the Workflow hibernates at `step.waitForEvent("await-initial-confirm")`; `tasks/get` then returns `input_required` with an elicitation form stating the size and an HMAC-sealed `requestState` bound to org + user; `tasks/update` verifies the seal and live D1 membership before sending `report-confirm` or `report-cancel`. A `TaskStatus` React widget shows progress, the confirmation note, and the finished report. Step 13's `start_sales_report`, `get_report_status` and `approve_report` stay unchanged, plus a plain `cancel_sales_report` tool sharing `cancelOwnedWorkflow`, so clients without Tasks support can run and cancel reports.

To run: from `step-14-tasks/`, `npm install`, `npm run build:widgets`, `npm run typecheck`, `npm test` (104 tests pass with `npx vitest run --maxWorkers=1`), `npm run db:migrate` (migration 011 adds `confirmation_meta`), `npm run db:seed-bulk -- <org-id> 1200 shared`, `npm run deploy`. Live server: https://learn-mcp-step-14.aibusiness291.workers.dev/mcp. To test in Claude or ChatGPT, add that URL as a remote/custom MCP server, sign in as `aaniq@gmail.com`, then start a report with `start_sales_report`, poll `get_report_status`, approve with `approve_report`, or cancel with `cancel_sales_report`.

## My decisions

- Kept step 13's plain start/status/approve tools unchanged and added `cancel_sales_report` as a fallback, so both Claude and ChatGPT can cancel a run without the Tasks extension (seen in `claude-3.png`, where the client initially had no cancel tool until the new one was deployed).
- Built `generate_sales_report` as a new tool rather than changing `start_sales_report`, so Tasks-capable clients get a task handle while existing clients keep their familiar synchronous reply.
- Used the Workflow instance ID as the `taskId` and read status from `workflow.get(id).status()` plus the `reports` row, never from Worker memory, so any stateless replica can answer `tasks/get`.
- Returned the same generic "No task with that ID" error for another company's task and an unknown ID, logging the true reason server-side so a guessed ID reveals nothing.
- Put the large-report confirmation behind an HMAC-sealed `requestState` bound to org + user, and re-check live D1 membership when `tasks/update` arrives, so removal or demotion while waiting cancels the task with a clear reason.
- Let the host render the elicitation form while `TaskStatus` shows the size and a note; the widget does not submit the answer itself.

## Client support status

Tasks (`io.modelcontextprotocol/tasks`) is not checked for Claude (web/Desktop) or ChatGPT in the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), so the screenshots show the fallback tools (`start_sales_report`, `get_report_status`, `approve_report`, `cancel_sales_report`). `generate_sales_report`, `tasks/get`, `tasks/update`, `tasks/cancel` and the `TaskStatus` widget are wired and covered by tests, ready when a client declares the extension.

## Screenshots

- `claude-1.png`: Started a 12-month sales report in Claude (`a174123c-…`), got the run ID immediately, then called `get_report_status` and saw `running` at `awaiting_approval`, `finished: false`, no summary yet.
- `claude-2.png`: Approved that run with `approve_report`; `get_report_status` then showed the finished report with 1,095 orders and total revenue 655,123.25.
- `claude-3.png`: Started a second run (`70d665ee-…`) and tried to cancel it before `cancel_sales_report` existed, so Claude reported no cancel tool; the run stayed at `awaiting_approval` with no approval given. Also asked for "company B", and Claude showed only `aaniq personal company` was connected at that point.
- `claude-4.png`: The step-14 custom connector in Claude, connected to `https://learn-mcp-step-14.aibusiness291.workers.dev/mcp`, listing its interactive, read-only and write/delete tools.
- `chatgpt-1.png`: Started a 12-month report in ChatGPT (`a331552e-…`), `queued`, then polled `get_report_status` and saw `Running`, `read-orders-page-3`.
- `chatgpt-2.png`: Processing completed and reached `awaiting_approval` (approval required, not yet published), then `approve` was called.
- `chatgpt-3.png`: Approved and published summary — period 2 January 2026 – 2 January 2027, total revenue 652,886.30, 1,087 orders, 28,281 units, average order value 600.63, with a monthly revenue bar chart (November strongest at 81,962.20).
- `chatgpt-4.png`: Top five products and customers by revenue, plus publication status (approval successful, publication complete, 3 data pages, 1,087 orders, run ID `a331552e-…`).
- `chatgpt-5.png`: `list_my_companies` in ChatGPT showing `aaniq company b personal company` (`XUbxITBRr2tVThvxyLR3r5vfJ9arksLE`, Admin) as the connected company, and ChatGPT refusing to show "aaniq personal company" data because it belongs to another company.
- `chatgpt-6.png`: The step-14 connector settings page in ChatGPT, connected as `aaniqcompanyb@gmail.com` to `https://learn-mcp-step-14.aibusiness291.workers.dev/mcp`.

## Practice

Practice: 1 D, 2 D, 3 A, 4 A, 5 B, 6 B, 7 D, 8 A, 9 B, 10 D, 11 A, 12 C, 13 A, 14 C, 15 C

## Reflection

- What I learned: Maine seekha ke Tasks extension long-running work ko track aur pause karke human confirmation lene mein kaise madad karta hai, aur HMAC security kyun zaroori hai.
- What was hard, and how I got past it: Sabse mushkil SDK ke naye envelope changes samajhna tha; maine documentation aur tests check karke issue solve kiya.
- What I will learn next on my own: Ab main Events extension mein polling, push aur webhook delivery ka farq aur different clients ki support samajhna chahta hoon.
