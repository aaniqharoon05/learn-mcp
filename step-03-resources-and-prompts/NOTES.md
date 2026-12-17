Live /mcp URL: https://learn-mcp-step-03.aaniq-mcp.workers.dev/mcp

# Step 03 notes

## Why MCP prompts are rarely used today

An MCP prompt is a ready-made message template that a person explicitly chooses. It can save typing for a repeatable request, but it does not do the work by itself: it places messages in the conversation, and then the model must use the server's tools or resources. Clients also choose how prompts appear, and the menus or slash-command interfaces differ. That makes prompts easy to miss and less consistent across clients.

## How a skill served over MCP differs

- **Who picks it:** The person explicitly picks a prompt. A skill is reusable know-how that the model can select when the task calls for it.
- **When it loads:** A prompt is added when the person runs it. A skill can be loaded on demand when the model needs its instructions, rather than being run as a one-time user message.
- **Why it travels better:** A prompt depends on each client exposing a prompt picker or slash command. A skill is served as an MCP resource, so clients that support the Skills over MCP extension can discover and read the same instructions through the server. The skill's content and loading mechanism are not tied to a particular client's prompt menu.

Skills over MCP support is still rolling out across clients, so a server should check each target client's support. Step 10 builds this pattern.

## Tag behavior in this step

The notes currently have no stored tag field. The optional `tag` argument to `summarize_notes` is therefore treated as a keyword search over note titles and bodies through `list_notes`, not as a formal tag filter.
## Which MCP primitive each feature uses

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model chooses whether to search notes and supplies the optional query, sort order, and result limit. |
| `get_note` | Tool | The model calls it when it needs one note by ID. It returns data without changing the note. |
| `create_note` | Tool | Saving a note changes stored data, so it is an explicit action the model invokes for the user. |
| `delete_note` | Tool | Deleting changes stored data and is consequential, so it stays an explicit tool call. |
| `note://{id}` resource template | Resource | It exposes read-only note content at a stable URI that the host or user can choose to attach. `resources/list` enumerates notes, and `resources/read` returns a selected note. |
| `summarize_notes` | Prompt | It is a reusable message template the person chooses. It guides the model to find notes using tools and read them as resources; the prompt itself does not fetch or change data. |
| Resource-list-changed notification | Neither; protocol notification | It tells listening clients that the available resource list changed. It is an update signal, not a tool, resource, or prompt. |

### Suggested changes

Nothing needs to move to a different primitive. `get_note` and the note resource both read a note, but they serve different control paths: the model calls `get_note` when it needs data, while a person or host can attach the resource by URI. Keep both for this lesson. The one limitation to address in a later iteration is that `tag` is currently a keyword search, not a real note tag; add stored tag data if Stockroom needs true tag filtering.

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 B, 14 A, 15 B

## Reflection

What I learned: How to build and use prompts and resources with a custom MCP server in Claude and ChatGPT.
What was hard and how I got past it: Nothing was difficult.
What I will learn next on my own: I will try to build real resources in projects.
