# Step 01 notes

## MCP endpoint

`https://learn-mcp-step-01.aaniq-mcp.workers.dev/mcp`

## Tools

- `greet`: requires a person's name and returns a friendly greeting.
- `get_time`: accepts an optional IANA time zone (UTC by default) and returns the current time and ISO timestamp.

## Architecture

A TypeScript Cloudflare Worker serves MCP over Streamable HTTP at `/mcp`. The module-level `createMcpHandler` uses a factory that creates a fresh MCP `McpServer` and registers both tools for each request, so request-specific server state is not shared between calls. Zod schemas validate tool inputs and outputs.

## Validation

- `npm run typecheck` — passed.
- `npm test` — passed; exercises 20 concurrent greeting calls and checks each response matches its caller's name.
- Local MCP Inspector — listed both tools and successfully called them.
- Deployed MCP Inspector — listed both tools; calling `greet` with `name=Ada` returned `Hello, Ada!`.
- Claude Desktop — connector connected; chat screenshot shows `greet` returning `Hello, Aaniq!` and `get_time` returning the time in Karachi (`Asia/Karachi`).
- ChatGPT — plugin connected; chat screenshot shows `greet` and the time tool invoked successfully, with the time response identifying Karachi (`Asia/Karachi`).

## Deployment status

**Deployed** with Cloudflare CLI as Worker `learn-mcp-step-01`. The public endpoint above is live and both Claude and ChatGPT connector calls are shown working in the screenshots.

## Commands

Run from this folder:

- Install dependencies: `npm install`
- Start local development: `npm run dev`
- Type check: `npm run typecheck`
- Run tests: `npm test`
- Deploy: `npm run deploy` (after signing in with `npx cf auth login`)

## Screenshot evidence

- `claude_plugin.png.png` — Claude connector details and connected tools.
- `claude_chat.png.png` — Claude chat calls to `greet` and `get_time`.
- `chatgpt_plugin.png.png` — ChatGPT plugin/app connection.
- `chatgpt_chat.png.png` — ChatGPT chat calls to `greet` and `get_time`.
