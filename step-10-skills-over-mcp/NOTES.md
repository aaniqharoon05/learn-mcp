https://learn-mcp-step-10.aaniq-mcp.workers.dev/mcp

## What I built

- `skills/monthly-sales-review/SKILL.md` — the shared, versioned skill folder next to the tools it orchestrates. It gives the ordered multi-tool procedure (`get_sales_summary` → `answer_business_question` → `list_orders` → `search_sales_policy` → `find_products`), the chart/table widget choice, and the short narrative plus recommendations structure.
- `src/skills.ts` — attaches `SkillsExtension` from `@modelcontextprotocol/server/ext/skills` to `createServer()` in `src/index.ts`. It declares `io.modelcontextprotocol/skills` + `resources`, owns `skills/list`, `skills/get` and `resources/read`, validates entries from `skillEntry()`, and sets `cacheHint: { ttlMs: 0, cacheScope: "private" }`.
- `src/playbook.ts` + `db/migrations/007_company_playbook.sql` — the per-company `company-playbook` skill built from `company_settings.sales_targets`, `product_terms` and `signoff_steps` in Neon; `update_company_playbook` (admin-only, Zod 4 `.strict()`, 1000 printable chars per field) stores plain quoted data; the skill URI is `skill://o<16-hex>/company-playbook/SKILL.md` derived from the verified `orgId`; `metadata.settings_sha256` plus the rendered text change the file digest whenever settings change, so clients re-approve.
- `test/skills.test.ts` and `test/playbook.test.ts` — SDK `SkillsClient` tests over `createMcpHandler` on the 2026-07-28 protocol, covering cross-tenant isolation through `skills/list`, `skills/get` and `resources/read`, private cache scope, digest changes, and member denial of the admin tool.

## Deploy and verification

- Deployed `learn-mcp-step-10`, version `9494b18a-9815-49ee-85fc-99f3fdf2ba68`, on 2026-12-29; unauthenticated POST to `/mcp` returns `401` (OAuth gate active).
- Migrations applied to both the shared and enterprise step-10 Neon branches (`007_company_playbook.sql`); `npm run db:check-rls` passed: 7 tables, safe policies, cross-tenant read/write, unfiltered-query and missing-tenant checks.
- Both companies in D1 use the `shared` / `HYPERDRIVE_SHARED` tenant route and were bulk-seeded in Neon (`npm run db:seed-bulk -- <org-id> 1200 shared`):
  - Company A `ViLvAAfjzQPfcdhMDBmI3hSmqgG7fD5d`: 60 customers, 8 categories, 120 products, 1,200 orders, 3,005 order items, 3,005 flat rows.
  - Company B `iAyaSMcQlNOVgO2BlucziSX9I3881EC2`: 60 customers, 8 categories, 120 products, 1,200 orders, 2,987 order items, 2,987 flat rows.
- `npm run typecheck`, `npm test` (39 tests, 6 files) and `npm run build` passed.

### Client support and skill-trigger checks

- Tested setup: Claude connected as Company A, ChatGPT connected as Company B; screenshots saved in this step folder (`claude (1).png`, `claude (2).png`, `chatgpt (1).png`, `chatgpt (2).png`).
- [Client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) status observed: Claude used the server's skills (beta working on this plan); ChatGPT showed no skill indicator (matrix lists Partial support) — the review still worked from tool descriptions. MCP Inspector v2.2.10 does have a Skills tab despite the blank matrix cell.
- Claude (Company A): skills were used — the trace showed "Checking the skills for the monthly sales review", "Looking up the company playbook skill", and "Read guidance for making the review doc SKILL.md", along with `Get Company Settings`, `Answer Business Question` and `Search Sales Policy` calls tied to monthly sales targets, discount approval sign-off, product terms, payment terms and returns.
- ChatGPT (Company B): no skill prompt, import or `SKILL.md` indicator shown; it ran tools ("Analyzed monthly revenue, sales trends, customers, and currency settings") and produced "COMPANY B — Monthly Sales Review" for January–December 2026 from the tool descriptions.
- Re-approval check after `update_company_playbook`: after changing the playbook settings, `settingsDigest` changed and Claude showed a new approval prompt for the updated `company-playbook` `SKILL.md` before loading it (content-bound approval revoked and re-requested).
- MCP Inspector (v2.2.10): signed in as Company A, Skills tab showed 2 skills over 1 page — `skill://monthly-sales-review/SKILL.md` and `skill://o7ce5fc1b0b390929/company-playbook/SKILL.md`; `Fetch with skills/get` / `Verify all` passed with 0 errors, 0 warnings, and `resources/read` on both `SKILL.md` URIs returned OK. Signed in as Company B, the same tab showed `skill://monthly-sales-review/SKILL.md` and `skill://o3decdaadbcd1ee4e/company-playbook/SKILL.md` only — Company A's playbook URI was absent, confirming `skills/list` isolation across companies. Both connections were LEGACY protocol, so `cacheScope: "private"` / `ttlMs: 0` fields were not on the wire here (verified on 2026-07-28 in `test/skills.test.ts`).

## Practice

Practice: 1B 2C 3D 4B 5C 6A 7D 8B 9C 10A 11C 12A 13A 14D 15D

What I learned: Tools model ko batate hain ke woh kya kar sakta hai, aur skill batati hai ke kai tools ko kis order aur soch se chalana hai, jaise monthly sales review banana. Skills over MCP me `skills/list` sirf chhota frontmatter aur file digests bhejta hai, aur poora `SKILL.md` tabhi load hota hai jab client ko zaroorat ho, isse model ka context chhota rehta hai.
What was hard and how I got past it: Sabse mushkil ye tha ke har skill handler sahi company dekhe aur doosri company ka playbook kabhi na de. Maine har `skills/list`, `skills/get` aur `resources/read` call par verified tenant `ctx.http.authInfo.extra.tenant` se liya, playbook URI usi `orgId` se banaya, aur sirf exact URIs allow kiye — isliye doosri company ka URI maangne par `-32602` milta hai.
What I will learn next on my own: Step 11 me main seekhna chahta hoon ke Durable Objects chhoti per-user state, jaise draft orders aur rate limits, kaise rakhte hain, aur naam verified company aur user IDs se `org:<orgId>:user:<userId>` ki tarah banate hain taake ek user ki state doosre tak na le jaye.
