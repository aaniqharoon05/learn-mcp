import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import { readFileSync } from "node:fs";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import type { OrderImportMessage } from "./src/imports.ts";
import { ORDER_IMPORTS_DLQ, ORDER_IMPORTS_QUEUE } from "./src/queue-names.ts";
import { SALES_REPORT_WORKFLOW_NAME } from "./src/workflow-names.ts";

const localVars = readFileSync(".dev.vars", "utf8");
function localConnectionString(binding: "HYPERDRIVE_SHARED" | "HYPERDRIVE_ENTERPRISE"): string {
  const key = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
  const value = localVars.split(/\r?\n/).find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1).trim();
  return value || "postgresql://stockroom_connector:replace-me@localhost:5432/neondb?sslmode=require";
}

// Define the Worker once so the binding to UserState can infer its RPC type.
const workerConfig = defineWorker({
  name: "learn-mcp-step-14",
  compatibilityDate: "2026-12-31",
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
    GenerateSalesReportWorkflow: exports.workflow({ name: SALES_REPORT_WORKFLOW_NAME }),
  },
  env: {
    AUTH_DB: bindings.d1({ id: "e44a70e3-3a47-4bf4-9eb6-0f1fe58d91fc" }),
    SETTINGS: bindings.kv({ id: "01148ceb7d6c4ebf8bb6d037814a752f" }),
    HYPERDRIVE_SHARED: bindings.hyperdrive({ id: "231bb9e996ed44d2be59ec934bec6258", dev: { connectionString: localConnectionString("HYPERDRIVE_SHARED") } }),
    HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "83ed8114a03e4fd98fde812d2dc0d369", dev: { connectionString: localConnectionString("HYPERDRIVE_ENTERPRISE") } }),
    AI: bindings.ai(),
    BETTER_AUTH_SECRET: bindings.secret(),
    ORDER_IMPORTS: bindings.queue<OrderImportMessage>({ name: ORDER_IMPORTS_QUEUE }),
  },
  triggers: [
    triggers.queue({
      name: ORDER_IMPORTS_QUEUE,
      maxBatchSize: 1,
      maxBatchTimeout: 5,
      maxConcurrency: 6,
      maxRetries: 3,
      retryDelay: 30,
      deadLetterQueue: ORDER_IMPORTS_DLQ,
    }),
    triggers.queue({
      name: ORDER_IMPORTS_DLQ,
      maxBatchSize: 10,
      maxBatchTimeout: 5,
      maxRetries: 3,
      retryDelay: 30,
    }),
  ],
});

export default defineConfig({
  worker: defineWorker({
    ...workerConfig,
    env: {
      ...workerConfig.env,
      USER_STATE: bindings.durableObject({ worker: workerConfig, exportName: "UserState" }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: SALES_REPORT_WORKFLOW_NAME,
        worker: workerConfig,
        exportName: "GenerateSalesReportWorkflow",
      }),
    },
  }),
});
