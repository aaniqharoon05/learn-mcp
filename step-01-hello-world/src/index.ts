import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z.string().trim().min(1).max(100).describe("The person's name."),
});

const greetOutputSchema = z.object({
  message: z.string(),
});

const timeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .refine((timezone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone });
        return true;
      } catch {
        return false;
      }
    }, "Enter a valid IANA time zone, such as Asia/Karachi.")
    .optional()
    .describe("An IANA time zone, such as Asia/Karachi. Defaults to UTC."),
});

const timeOutputSchema = z.object({
  timezone: z.string(),
  currentTime: z.string(),
  isoTime: z.string(),
});

function createServer(): McpServer {
  const server = new McpServer({
    name: "stockroom-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Greet a person by name. Use this when someone asks for a greeting.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
    },
    async ({ name }) => {
      const result = greetOutputSchema.parse({ message: `Hello, ${name}!` });
      return {
        content: [{ type: "text", text: result.message }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Return the current time in an IANA time zone. Defaults to UTC.",
      inputSchema: timeInputSchema,
      outputSchema: timeOutputSchema,
    },
    async ({ timezone }) => {
      const selectedTimezone = timezone ?? "UTC";
      const now = new Date();
      const result = timeOutputSchema.parse({
        timezone: selectedTimezone,
        currentTime: new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: selectedTimezone,
        }).format(now),
        isoTime: now.toISOString(),
      });
      return {
        content: [{ type: "text", text: result.currentTime }],
        structuredContent: result,
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler;
