import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// Build one widget at a time (`--mode <name>`). vite-plugin-singlefile only
// inlines everything when there is a single HTML entry; multi-entry builds
// emit shared JS chunks, which the MCP Apps iframe CSP would block.
const widgetNames = ["orders-table", "sales-chart", "order-form", "task-status"] as const;

export default defineConfig(({ mode }) => {
  if (!(widgetNames as readonly string[]).includes(mode)) {
    throw new Error(`Pass a widget name with --mode (one of: ${widgetNames.join(", ")}).`);
  }

  return {
    plugins: [react(), viteSingleFile({ outputFileName: `${mode}.html` })],
    build: {
      outDir: "widget-dist",
      emptyOutDir: false,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: {
        input: resolve(import.meta.dirname, `widgets/${mode}.html`),
      },
    },
  };
});
