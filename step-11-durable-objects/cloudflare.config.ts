import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import { readFileSync } from "node:fs";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const localVars = readFileSync(".dev.vars", "utf8");
function localConnectionString(binding: "HYPERDRIVE_SHARED" | "HYPERDRIVE_ENTERPRISE"): string {
  const key = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
  const value = localVars.split(/\r?\n/).find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1).trim();
  return value || "postgresql://stockroom_connector:replace-me@localhost:5432/neondb?sslmode=require";
}

// Define the Worker once so the binding to UserState can infer its RPC type.
const workerConfig = defineWorker({
  name: "learn-mcp-step-11",
  compatibilityDate: "2026-12-30",
  // Capture request status/path while redacting OAuth query parameters.
  observability: {
    enabled: true,
    headSamplingRate: 1,
    redactQueryString: true,
  },
  entrypoint,
  exports: {
    // Registers the SQLite-backed Durable Object class with Cloudflare.
    UserState: exports.durableObject({ storage: "sqlite" }),
  },
  env: {
    AUTH_DB: bindings.d1({ id: "4c590f5e-e965-4023-aad7-ed52a45562cf" }),
    SETTINGS: bindings.kv({ id: "a1174920cc0545fe9a72a17a6e01efae" }),
    HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "64e215eb62de4e3ba8490bca6d615d84", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
    HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "9eb6546a128643e78c0ecc1eb66e77f2", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
    AI: bindings.ai(),
    BETTER_AUTH_SECRET: bindings.secret(),
  },
});

export default defineConfig({
  worker: defineWorker({
    ...workerConfig,
    env: {
      ...workerConfig.env,
      USER_STATE: bindings.durableObject({ worker: workerConfig, exportName: "UserState" }),
    },
  }),
});
