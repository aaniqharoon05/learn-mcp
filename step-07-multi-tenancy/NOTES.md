Live MCP URL: https://learn-mcp-step-07.aaniq-mcp.workers.dev/mcp

## Done when

Stockroom's sales server resolves one tenant context per request, routes shared and enterprise tenants through the appropriate database, and rejects cross-tenant access.

## What I built

- `TENANCY.md` compares shared tables with RLS, schema per tenant, and database/project per tenant, then records the decision to use shared tables with RLS for the standard tier and a dedicated Neon database for enterprise tenants.
- A tenant module resolves `{ orgId, userId, role, tier }` from the verified token and re-checks membership and role on every request.
- Tenant-scoped helpers create company-prefixed KV keys, Durable Object names, and `TenantEnvelope` values for later background work.
- A tenant router hides the shared-versus-dedicated database choice from business tools.
- Company tools cover `list_my_companies`, company settings, admin-only settings updates, member invitations, and member removal.
- Company settings are cached under `org:<orgId>:settings` and invalidated after updates.
- The organization-linked OIDC SSO design is documented, including the rule that changing companies requires reconnecting with a token for the selected company.
- `test/tenancy/cross-tenant.test.ts` covers guessed IDs, foreign company bindings, missing tenant predicates, forged company switches, and access after member removal.

## Deployment

The Worker is configured as `learn-mcp-step-07` with the endpoint above. Confirm the deployed `/mcp` endpoint and replace this section with the deployment output after running `npm run deploy` from this folder.

## Local test result

`npm.cmd test` was attempted on 2026-12-25. The Cloudflare Vitest pool could not start in this environment because `cloudflare:test-internal` was unavailable and the runtime could not open its required socket. The suite therefore did not produce a valid pass/fail result and must be rerun in the supported Workers test environment.

## Claude and ChatGPT checks

Screenshots currently committed in this step show the client checks:

- Claude: `claude_mcp.png`, `claude_chat (1).png`, and `claude_chat (2).png`.
- ChatGPT: `chagpt_mcp.png`, `chatgpt (1).png`, `chatgpt (2).png`, and `chatgpt (3).png`.

Before submission, confirm that the screenshots show two companies seeing only their own data, a member being refused when changing settings, an admin succeeding, reconnection to another company, and a cross-company order request being refused. Crop any private information.

## Practice

Practice: 1D 2B 3A 4C 5B 6D 7C 8A 9B 10C 11A 12B 13D 14A 15D

## Reflection

What I learned: Maine multi-tenant MCP servers mein tenant context, shared tables ke saath RLS, aur enterprise tenants ke liye dedicated database isolation seekhi. Maine yeh bhi samjha ke company ka faisla verified token se aana chahiye, tool input se nahi.
What was hard and how I got past it: Sab se mushkil hissa shared aur dedicated tenants ko ek hi tenant router ke peeche rakhna tha. Maine tenant module, transaction-level RLS, scoped keys aur cross-tenant tests ko dobara check karke is mushkil ko hal kiya.
What I will learn next on my own: Main aglay step mein pgvector, tenant-scoped semantic search, citations aur abstention ko apne MCP server mein implement karna seekhunga.
