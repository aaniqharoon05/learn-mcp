import { bindings, defineConfig } from "cf/config";
import { readFileSync } from "node:fs";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const localVars = readFileSync(".dev.vars", "utf8");
function localConnectionString(binding: "HYPERDRIVE_SHARED" | "HYPERDRIVE_ENTERPRISE"): string {
  const key = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
  const value = localVars.split(/\r?\n/).find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1).trim();
  return value || "postgresql://stockroom_connector:replace-me@localhost:5432/neondb?sslmode=require";
}

export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-12-24",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "26fff65d-4ead-4fd8-b7da-5dfddacb9a33" }),
      SETTINGS: bindings.kv({ id: "983c6dc3823b49a79ffbdd1934cac18a" }),
      HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "4e431e955a6e4c1288c7ea536a744b55", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "49770f5f813e4873905d4b67ff9ed0c3", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
