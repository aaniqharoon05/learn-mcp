import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-18",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      NOTES: bindings.kv({ id: "636ce1f2cc824cb9853ffa907cd8e408" }),
      AUTH_DB: bindings.d1({ id: "856a52f9-ec8c-4dcb-8dce-5f4ed2c24c18" }),
    },
  },
});
