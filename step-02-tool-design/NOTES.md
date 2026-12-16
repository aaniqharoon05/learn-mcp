Live MCP URL: https://learn-mcp-step-02.aaniq-mcp.workers.dev/mcp

## Done when

The four notes tools are deployed and the model chooses the right operation in Claude and ChatGPT.

## What I built

- `list_notes` searches saved notes and supports newest/oldest ordering and a bounded result count.
- `get_note` retrieves a note by UUID.
- `create_note` saves a title and body.
- `delete_note` removes a note by UUID.
- Notes are stored in the step 02 Workers KV namespace bound as `NOTES`.
- Successful tool calls return structured data and a readable text summary. Read tools have `readOnlyHint`; `delete_note` has `destructiveHint`.
- Input validation and not-found errors explain what needs correcting or how to find a valid note ID.

## Deployment

Installed the step dependencies with `npm install` and deployed from `step-02-tool-design/` with `npm run deploy`. Cloudflare deployed Worker `learn-mcp-step-02` and reported the `NOTES` KV binding.

## Claude and ChatGPT checks

Screenshots show the model selecting the relevant notes operation in both clients:

- **Claude:** saved a note, searched notes, retrieved the saved note, deleted it, then listed notes again and got an empty result.
- **ChatGPT:** saved a note, searched notes, retrieved the saved note, deleted it, then listed notes again and got an empty result.

Screenshots: `claude.png`, `claude-2.png`, `claude-3.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, and `chatgpt-4.png`.

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D, 11 A, 12 C, 13 D, 14 C, 15 B

## Reflection

What I learned: I learned how MCP tools are defined and the best practices for naming tools and writing descriptions.
What was hard and how I got past it: Nothing was hard in this step.
What I will learn next on my own: I will learn how to add more error handling and define new tools.

