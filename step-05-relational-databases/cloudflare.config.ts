import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-20",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "da94355b-9636-4c12-9017-db121a41d029" }),
      DATABASE_URL: bindings.secret(),
    },
  },
});
