import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import ordersTableHtml from "../widget-dist/orders-table.html?raw";
import salesChartHtml from "../widget-dist/sales-chart.html?raw";
import orderFormHtml from "../widget-dist/order-form.html?raw";
import taskStatusHtml from "../widget-dist/task-status.html?raw";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";

// Widget HTML is built by `npm run build:widgets` (vite.widgets.config.ts) and
// imported as static strings, because a Worker has no filesystem at runtime.
export const widgetResources = {
  [ORDERS_TABLE_URI]: {
    name: "Stockroom Orders Table",
    description: "Interactive table of individual company orders (date, customer, order ID, total), shown by list_orders when the user wants to browse or inspect orders or see a table of them.",
    html: ordersTableHtml,
  },
  [SALES_CHART_URI]: {
    name: "Stockroom Sales Chart",
    description: "Interactive bar chart of aggregated sales by month, product or customer, shown by get_sales_summary when the user wants a chart, trend, ranking or breakdown.",
    html: salesChartHtml,
  },
  [ORDER_FORM_URI]: {
    name: "Stockroom Order Form",
    description: "Interactive order-entry form that loads the signed-in company's customers and products and submits a new order through create_order, shown by open_order_form when the user wants to place or enter a new order.",
    html: orderFormHtml,
  },
  [TASK_STATUS_URI]: {
    name: "Stockroom Task Status",
    description: "Progress and final report for a long-running sales report task, shown by generate_sales_report and tasks/get.",
    html: taskStatusHtml,
  },
} as const;

export type WidgetUri = keyof typeof widgetResources;

// Self-contained bundles need no external origins. Declaring an empty CSP is
// the secure default in the MCP Apps spec and keeps behaviour the same across
// Claude and ChatGPT.
const uiMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
  },
};

export function registerWidgetResources(server: McpServer): void {
  for (const [uri, resource] of Object.entries(widgetResources)) {
    registerAppResource(
      server,
      resource.name,
      uri,
      { description: resource.description, _meta: uiMeta },
      () => ({
        contents: [{
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: resource.html,
          _meta: uiMeta,
        }],
      }),
    );
  }
}
