# Step 00: Readiness Check

## Tool versions

- Node.js: `v24.24.0`
- npm: `11.8.0`
- Git: `2.52.0.windows.1`
- Cloudflare CLI (`npx cf --version`): `1.1.0`
- PowerShell environment variable: `STOCKROOM_ENV` printed `dev` in the shell where it was set and was empty in a fresh shell.

## Readiness checks

| Check | Passed? | What I read |
| --- | --- | --- |
| Git and GitHub | Yes — fork is cloned; `origin` is `aaniqharoon05/learn-mcp`, `upstream` is `panaversity/learn-mcp`, and `main` is clean. `NOTES.md` is committed as `6cc81ec`, tagged `step-00-done`, and pushed to `origin/main`. | None |
| The terminal | Yes — required tools are available and the environment-variable behavior was checked. | None |
| Reading TypeScript | Yes — invalid fractional quantity fails validation; `await` waits for the fetch response; a 404 returns an error result. | None |
| HTTP, JSON and APIs | Yes — GitHub API returned `200`; content type was JSON; default branch was `main`; a missing repo is expected to return `404`. | None |
| SQL basics | Yes — the query result is `Karachi Foods | 500`; `orders.customer_id` refers to `customers.id`. | None |
| Keeping secrets safe | Yes — local values go in `.dev.vars`, production values use `cf workers secrets update`, and a leaked key must be rotated and revoked. | None |
| Working with an AI coding agent | Adapted to Codex — this Codex session can access the local fork and run approved commands; it has not committed or pushed. The Claude Project and skills are set up, but the Claude thread and skill test are deferred. | None |

## Reflection

1. Maine seekha ke Node ka version check karna zaroori hai aur environment variable sirf ek terminal session mein rehta hai.
2. Kuch mushkil nahi tha.
3. Ab main TypeScript aur SQL ke book sections khud parhunga.
