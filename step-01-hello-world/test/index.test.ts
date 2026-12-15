import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

it("keeps 20 concurrent greetings isolated across MCP requests", async () => {
  const names = Array.from({ length: 20 }, (_, index) => `Learner ${index + 1}`);
  const transport = new StreamableHTTPClientTransport(
    new URL("https://step-01.test/mcp"),
    {
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    },
  );
  const client = new Client({ name: "step-01-test", version: "1.0.0" });

  await client.connect(transport);
  try {
    const results = await Promise.all(
      names.map((name) =>
        client.callTool({ name: "greet", arguments: { name } }),
      ),
    );

    expect(
      results.map((result) => result.structuredContent),
    ).toEqual(names.map((name) => ({ message: `Hello, ${name}!` })));
  } finally {
    await client.close();
  }
});
