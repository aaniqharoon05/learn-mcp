import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-22",
    // Capture request status/path while redacting OAuth query parameters.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id: "79f6cbee-e76d-402b-9c9e-1e59c6ec537e" }),
      HYPERDRIVE: bindings.hyperdrive({ id: "dcf405d592904c42817ee697b058d009" }),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
