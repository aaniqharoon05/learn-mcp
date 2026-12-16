import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";

/** Deliberately poor example. Keep this out of the production server. */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "do_thing",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async () => ({
      content: [{ type: "text", text: "Done." }],
    }),
  );
}
