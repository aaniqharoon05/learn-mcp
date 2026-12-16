import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

it("creates, lists, retrieves, and deletes a note through MCP", async () => {
  const transport = new StreamableHTTPClientTransport(
    new URL("https://step-02.test/mcp"),
    {
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    },
  );
  const client = new Client({ name: "step-02-test", version: "1.0.0" });
  const title = `Test note ${crypto.randomUUID()}`;
  const body = "The customer asked for a revised price list on Friday.";

  await client.connect(transport);
  try {
    const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
    expect(toolNames).toEqual([
      "list_notes",
      "get_note",
      "create_note",
      "delete_note",
    ]);

    const created = await client.callTool({
      name: "create_note",
      arguments: { title, body },
    });
    expect(created.isError).not.toBe(true);
    expect(created.structuredContent).toMatchObject({ title, body });
    const createdNote = created.structuredContent as { id: string };

    const listed = await client.callTool({
      name: "list_notes",
      arguments: { query: title, sort: "newest", limit: 10 },
    });
    expect(listed.isError).not.toBe(true);
    expect(listed.structuredContent).toMatchObject({
      count: 1,
      notes: [expect.objectContaining({ id: createdNote.id, title, body })],
    });

    const retrieved = await client.callTool({
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(retrieved.isError).not.toBe(true);
    expect(retrieved.structuredContent).toMatchObject({
      id: createdNote.id,
      title,
      body,
    });

    const deleted = await client.callTool({
      name: "delete_note",
      arguments: { id: createdNote.id },
    });
    expect(deleted.isError).not.toBe(true);
    expect(deleted.structuredContent).toEqual({
      id: createdNote.id,
      deleted: true,
    });

    const missing = await client.callTool({
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(missing.isError).toBe(true);
    expect(missing.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("Call list_notes"),
      }),
    );
  } finally {
    await client.close();
  }
});
