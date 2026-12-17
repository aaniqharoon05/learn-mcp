import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    compatibilityDate: "2026-12-16",
    entrypoint,
    env: {
      NOTES: bindings.kv({ id: "678d7cf0006e4025ae95fa45e6788d22" }),
    },
  },
});
