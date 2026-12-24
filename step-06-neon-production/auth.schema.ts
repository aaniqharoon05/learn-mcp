import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createPlugins } from "./src/auth.ts";

// The CLI reads plugin schemas from this config and emits SQLite SQL for D1.
// Runtime auth is created per request in src/index.ts with the real D1 binding.
export const auth = betterAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "https://learn-mcp-step-04.example",
  secret: "schema-generation-only-not-a-deployed-secret",
  disabledPaths: ["/token"],
  plugins: createPlugins("https://learn-mcp-step-04.example/mcp"),
});
