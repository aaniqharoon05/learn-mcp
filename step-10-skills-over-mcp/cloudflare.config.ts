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
    name: "learn-mcp-step-10",
    compatibilityDate: "2026-12-28",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "f09abe4f-04f4-40ce-a769-2a62482de817" }),
      SETTINGS: bindings.kv({ id: "d080791501f841dd958d84e0d9f6b9d5" }),
      HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "17b09613f126413f981cae963f1d0919", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "36fd9237e4df4609b525c79dd7c18102", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
      AI: bindings.ai(),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
