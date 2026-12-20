import { z } from "zod";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { withDatabase } from "./database.ts";
import type { RequestActor } from "./tenant.ts";

const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "best_customers",
  "orders_by_month",
  "average_order_value",
  "revenue_by_category",
  "largest_orders",
  "repeat_customers",
  "daily_revenue",
  "top_cities",
]);

const questionInputSchema = z.object({
  question: businessQuestionSchema.describe("Choose one named, reviewed business question."),
  limit: z.number().int().min(1).max(50).default(10).describe("Maximum result rows, from 1 to 50."),
});

const businessRowSchema = z.object({ label: z.string(), value: z.string(), detail: z.string() });
const answerOutputSchema = z.object({
  question: businessQuestionSchema,
  rows: z.array(businessRowSchema),
  count: z.number().int(),
});

const schemaDescriptionOutput = z.object({
  tables: z.array(z.object({ name: z.string(), columns: z.array(z.string()), keys: z.array(z.string()) })),
  tenantRule: z.string(),
});

const compareInputSchema = z.object({
  question: z.enum(["monthly_revenue", "top_products", "best_customers", "customer_cities"]),
});
const compareOutputSchema = z.object({
  question: z.string(),
  flatRows: z.array(businessRowSchema),
  normalizedRows: z.array(businessRowSchema),
  differences: z.array(z.string()),
});

const queries: Record<string, string> = {
  monthly_revenue: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS label,
      sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      count(DISTINCT o.order_id)::text || ' orders' AS detail
    FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY date_trunc('month', o.order_date)
    ORDER BY date_trunc('month', o.order_date) DESC LIMIT $2`,
  top_products: `SELECT p.name AS label, sum(i.quantity)::text AS value,
      sum(i.quantity * i.unit_price)::numeric(12,2)::text || ' revenue' AS detail
    FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
    WHERE i.org_id = $1 GROUP BY p.name ORDER BY sum(i.quantity) DESC, p.name LIMIT $2`,
  best_customers: `SELECT c.full_name AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      count(DISTINCT o.order_id)::text || ' orders' AS detail
    FROM customers c JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE c.org_id = $1 GROUP BY c.full_name, c.email
    ORDER BY sum(i.quantity * i.unit_price) DESC, c.full_name LIMIT $2`,
  orders_by_month: `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS label,
      count(*)::text AS value, 'orders' AS detail FROM orders
    WHERE org_id = $1 GROUP BY date_trunc('month', order_date)
    ORDER BY date_trunc('month', order_date) DESC LIMIT $2`,
  average_order_value: `SELECT 'Average order value' AS label,
      (sum(i.quantity * i.unit_price) / nullif(count(DISTINCT o.order_id), 0))::numeric(12,2)::text AS value,
      count(DISTINCT o.order_id)::text || ' orders' AS detail
    FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE o.org_id = $1`,
  revenue_by_category: `SELECT c.name AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      'revenue' AS detail FROM order_items i
    JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
    JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
    WHERE i.org_id = $1 GROUP BY c.name ORDER BY sum(i.quantity * i.unit_price) DESC LIMIT $2`,
  largest_orders: `SELECT o.order_id AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      c.full_name AS detail FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1 GROUP BY o.order_id, c.full_name
    ORDER BY sum(i.quantity * i.unit_price) DESC LIMIT $2`,
  repeat_customers: `SELECT c.full_name AS label, count(DISTINCT o.order_id)::text AS value,
      'orders' AS detail FROM customers c JOIN orders o
    ON o.org_id = c.org_id AND o.customer_id = c.customer_id
    WHERE c.org_id = $1 GROUP BY c.full_name, c.email HAVING count(DISTINCT o.order_id) > 1
    ORDER BY count(DISTINCT o.order_id) DESC LIMIT $2`,
  daily_revenue: `SELECT o.order_date::text AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      count(DISTINCT o.order_id)::text || ' orders' AS detail FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY o.order_date ORDER BY o.order_date DESC LIMIT $2`,
  top_cities: `SELECT c.city AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value,
      count(DISTINCT c.customer_id)::text || ' customers' AS detail FROM customers c
    JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE c.org_id = $1 GROUP BY c.city ORDER BY sum(i.quantity * i.unit_price) DESC LIMIT $2`,
};

function rowsFor(rows: Array<Record<string, unknown>>) {
  return rows.map((row) => ({
    label: String(row.label ?? ""),
    value: String(row.value ?? ""),
    detail: String(row.detail ?? ""),
  }));
}

export function registerBusinessTools(
  server: McpServer,
  getActor: (extra: { http?: { authInfo?: AuthInfo } }) => RequestActor,
) {
  server.registerTool(
    "describe_schema",
    {
      description: "Explain Stockroom's live sales design. Use this before answering questions about where a fact belongs or how tables relate. It returns table columns and composite keys, never customer rows.",
      inputSchema: z.object({}),
      outputSchema: schemaDescriptionOutput,
      annotations: { title: "Describe Sales Schema", readOnlyHint: true },
    },
    async (_input, extra) => {
      getActor(extra);
      const result = schemaDescriptionOutput.parse({
        tables: [
          { name: "staging.flat_sales", columns: ["org_id", "order_id", "order_date", "customer_name", "customer_email", "customer_city", "product_names", "category_name", "unit_price", "quantity", "line_total"], keys: ["No primary key; intentionally denormalized import table"] },
          { name: "customers", columns: ["org_id", "customer_id", "full_name", "email", "city"], keys: ["PK (org_id, customer_id)", "UNIQUE (org_id, email)"] },
          { name: "categories", columns: ["org_id", "category_id", "name"], keys: ["PK (org_id, category_id)", "UNIQUE (org_id, name)"] },
          { name: "products", columns: ["org_id", "product_id", "category_id", "name", "list_price"], keys: ["PK (org_id, product_id)", "FK (org_id, category_id) -> categories"] },
          { name: "orders", columns: ["org_id", "order_id", "customer_id", "order_date"], keys: ["PK (org_id, order_id)", "FK (org_id, customer_id) -> customers"] },
          { name: "order_items", columns: ["org_id", "order_id", "line_number", "product_id", "quantity", "unit_price"], keys: ["PK (org_id, order_id, line_number)", "FK (org_id, order_id) -> orders", "FK (org_id, product_id) -> products"] },
        ],
        tenantRule: "Every business query is scoped to the verified company from the access token; org_id is never accepted as a tool argument.",
      });
      return { content: [{ type: "text", text: `${result.tables.length} sales tables; every business key includes org_id.` }], structuredContent: result };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description: "Answer one named Stockroom sales question using a fixed, reviewed SQL query. Use for monthly revenue, products, customers, orders, categories, or cities. Never invent or submit SQL.",
      inputSchema: questionInputSchema,
      outputSchema: answerOutputSchema,
      annotations: { title: "Answer Business Question", readOnlyHint: true },
    },
    async ({ question, limit }, extra) => {
      const actor = getActor(extra);
      const rows = await withDatabase(async (client) => {
        const result = await client.query(queries[question], [actor.orgId, limit]);
        return rowsFor(result.rows as Array<Record<string, unknown>>);
      });
      const output = answerOutputSchema.parse({ question, rows, count: rows.length });
      return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description: "Compare one named question on the intentionally flat spreadsheet and normalized tables for your company. Use to explain duplicated facts and anomalies, including why repeated rows can show conflicting customer cities. Only four reviewed comparisons are available; arbitrary SQL is never accepted.",
      inputSchema: compareInputSchema,
      outputSchema: compareOutputSchema,
      annotations: { title: "Compare Flat and Normalized Designs", readOnlyHint: true },
    },
    async ({ question }, extra) => {
      const actor = getActor(extra);
      const comparisonSql: Record<string, [string, string]> = {
        monthly_revenue: [
          `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS label, sum(line_total)::numeric(12,2)::text AS value, 'flat spreadsheet' AS detail FROM staging.flat_sales WHERE org_id = $1 GROUP BY date_trunc('month', order_date) ORDER BY date_trunc('month', order_date)`,
          `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS label, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS value, 'normalized tables' AS detail FROM orders o JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.order_id WHERE o.org_id=$1 GROUP BY date_trunc('month', o.order_date) ORDER BY date_trunc('month', o.order_date)`,
        ],
        top_products: [
          `SELECT trim(x.product_name) AS label, sum(s.quantity)::text AS value, 'flat spreadsheet' AS detail FROM staging.flat_sales s CROSS JOIN LATERAL unnest(string_to_array(s.product_names, ';')) AS x(product_name) WHERE s.org_id=$1 GROUP BY trim(x.product_name) ORDER BY sum(s.quantity) DESC, trim(x.product_name)`,
          `SELECT p.name AS label, sum(i.quantity)::text AS value, 'normalized tables' AS detail FROM order_items i JOIN products p ON p.org_id=i.org_id AND p.product_id=i.product_id WHERE i.org_id=$1 GROUP BY p.name ORDER BY sum(i.quantity) DESC, p.name`,
        ],
        best_customers: [
          `SELECT customer_name AS label, sum(line_total)::numeric(12,2)::text AS value, 'flat spreadsheet' AS detail FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_name, customer_email ORDER BY sum(line_total) DESC, customer_name`,
          `SELECT c.full_name AS label, sum(i.quantity*i.unit_price)::numeric(12,2)::text AS value, 'normalized tables' AS detail FROM customers c JOIN orders o ON o.org_id=c.org_id AND o.customer_id=c.customer_id JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.order_id WHERE c.org_id=$1 GROUP BY c.full_name,c.email ORDER BY sum(i.quantity*i.unit_price) DESC,c.full_name`,
        ],
        customer_cities: [
          `SELECT customer_email AS label, string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS value, 'cities repeated across flat rows' AS detail FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_email ORDER BY customer_email`,
          `SELECT email AS label, city AS value, 'one city stored per customer' AS detail FROM customers WHERE org_id=$1 ORDER BY email`,
        ],
      };
      const [flatSql, normalizedSql] = comparisonSql[question];
      const result = await withDatabase(async (client) => {
        const [flat, normalized] = await Promise.all([
          client.query(flatSql, [actor.orgId]),
          client.query(normalizedSql, [actor.orgId]),
        ]);
        return { flatRows: rowsFor(flat.rows as Array<Record<string, unknown>>), normalizedRows: rowsFor(normalized.rows as Array<Record<string, unknown>>) };
      });
      const normByLabel = new Map(result.normalizedRows.map((row) => [row.label, row.value]));
      const differences = result.flatRows.flatMap((row) => {
        const normalizedValue = normByLabel.get(row.label);
        return normalizedValue !== row.value
          ? [`${row.label}: flat=${row.value}; normalized=${normalizedValue ?? "no row"}`]
          : [];
      });
      const output = compareOutputSchema.parse({ question, ...result, differences });
      return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
    },
  );
}
