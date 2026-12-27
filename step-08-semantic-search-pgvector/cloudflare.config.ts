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
    name: "learn-mcp-step-08",
    compatibilityDate: "2026-12-25",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "1db4defe-40f3-464a-adeb-1329e110ce54" }),
      SETTINGS: bindings.kv({ id: "26f107939140457888d00675ca98d345" }),
      HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "601c894ff20941dc8546794c42316fef", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "fd74e4b267d24d919a53ea933f36c43b", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
      AI: bindings.ai(),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
