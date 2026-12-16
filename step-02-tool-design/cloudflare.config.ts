import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-16",
    entrypoint,
    env: {
      NOTES: bindings.kv({ id: "94d6be68f06446eab7cd1708d98848b4" }),
    },
  },
});

