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
    name: "learn-mcp-step-09",
    compatibilityDate: "2026-12-27",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "7c19ff9c-6053-4c03-b64b-0b24b14529dd" }),
      SETTINGS: bindings.kv({ id: "15ea3d85c8034cdb9cf7523ef8738bf8" }),
      HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "97191ea1245443528fe84685b95c88d7", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "9828d949ced04eae9ee986f77389b39a", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
      AI: bindings.ai(),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
