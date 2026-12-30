import { z } from "zod";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { forTenant, tenantQuery } from "./database.ts";
import type { RequestActor } from "./tenant.ts";

// Zod 4 collapses an anyOf of bare types into `type: ["string", "null"]`, which some MCP
// clients reject when mapping tool schemas onto a single-`type` dialect. Describing the
// null branch keeps separate anyOf branches with one `type` each, preserving the
// null-vs-absent contract.
const nullableString = z.union([z.string(), z.null().describe("No value")]);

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

export const questionInputSchema = z.object({
  question: businessQuestionSchema.describe("Choose one named, reviewed business question."),
  limit: z.number().int().min(1).max(50).default(10).describe("Maximum result rows, from 1 to 50."),
}).strict();

const businessRowSchema = z.object({ label: z.string(), value: z.string(), detail: z.string() });
const answerOutputSchema = z.object({
  question: businessQuestionSchema,
  rows: z.array(businessRowSchema),
  count: z.number().int(),
});
export const salesSummaryInput = z.object({
  by: z.enum(["month", "product", "customer"]),
  limit: z.number().int().min(1).max(50).default(10),
}).strict();
const salesSummaryOutput = z.object({
  by: z.enum(["month", "product", "customer"]),
  rows: z.array(businessRowSchema),
  count: z.number().int(),
});

const schemaDescriptionOutput = z.object({
  tables: z.array(z.object({ name: z.string(), columns: z.array(z.string()), keys: z.array(z.string()) })),
  tenantRule: z.string(),
});

export const compareInputSchema = z.object({
  question: z.enum(["monthly_revenue", "top_products", "best_customers", "customer_cities"]),
}).strict();
const compareOutputSchema = z.object({
  question: z.string(),
  flatRows: z.array(businessRowSchema),
  normalizedRows: z.array(businessRowSchema),
  differences: z.array(z.string()),
});
export const listOrdersInput = z.object({
  from: z.string().date().optional(), to: z.string().date().optional(),
  customerId: z.string().uuid().optional(), productId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(50).default(20), cursor: z.string().max(300).optional(),
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, { message: "from must be on or before to" });
const listOrdersOutput = z.object({ orders: z.array(z.object({ orderId: z.string(), orderDate: z.string(), customer: z.string(), total: z.string() })), nextCursor: nullableString });
export const createOrderInput = z.object({ customerId: z.string().uuid(), items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(10000) }).strict()).min(1).max(50) }).strict();
export const businessToolInputSchemas = [questionInputSchema, salesSummaryInput, listOrdersInput, createOrderInput, compareInputSchema] as const;
const createOrderOutput = z.object({ orderId: z.string(), itemCount: z.number().int(), total: z.string() });

export const reviewedBusinessQueries: Record<string, string> = {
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
      inputSchema: z.object({}).strict(),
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
      const rows = await forTenant(actor, async (client) => {
        const result = await tenantQuery(client, actor.orgId, reviewedBusinessQueries[question], [actor.orgId, limit]);
        return rowsFor(result.rows as Array<Record<string, unknown>>);
      });
      const output = answerOutputSchema.parse({ question, rows, count: rows.length });
      return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
    },
  );

  server.registerTool("get_sales_summary", {
    description: "Summarize this company's sales by month, product, or customer. Results are capped to fit the conversation context.",
    inputSchema: salesSummaryInput,
    outputSchema: salesSummaryOutput,
    annotations: { title: "Get Sales Summary", readOnlyHint: true },
  }, async ({ by, limit }, extra) => {
    const actor = getActor(extra);
    const question = { month: "monthly_revenue", product: "top_products", customer: "best_customers" }[by];
    const rows = await forTenant(actor, async (client) => {
      const result = await tenantQuery(client, actor.orgId, reviewedBusinessQueries[question], [actor.orgId, limit]);
      return rowsFor(result.rows as Array<Record<string, unknown>>);
    });
    const output = salesSummaryOutput.parse({ by, rows, count: rows.length });
    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
  });

  server.registerTool("list_orders", {
    description: "List this company's orders with optional date, customer and product filters. Continue with nextCursor to fetch another page.",
    inputSchema: listOrdersInput, outputSchema: listOrdersOutput,
    annotations: { title: "List Orders", readOnlyHint: true },
  }, async (input, extra) => {
    const actor = getActor(extra);
    const cursor = input.cursor ? (() => {
      try { return z.object({ date: z.string().date(), id: z.string().min(1).max(100) }).parse(JSON.parse(atob(input.cursor!))); }
      catch { throw new Error("Invalid page cursor."); }
    })() : null;
    const result = await forTenant(actor, async (client) => tenantQuery(client, actor.orgId,
      `SELECT o.order_id, o.order_date::text, c.full_name,
        coalesce(sum(i.quantity * i.unit_price), 0)::numeric(12,2)::text AS total
       FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id
       LEFT JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.order_id
       WHERE o.org_id=$1 AND ($2::date IS NULL OR o.order_date >= $2)
         AND ($3::date IS NULL OR o.order_date <= $3)
         AND ($4::uuid IS NULL OR o.customer_id=$4)
         AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM order_items x WHERE x.org_id=o.org_id AND x.order_id=o.order_id AND x.product_id=$5))
         AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
       GROUP BY o.org_id,o.order_id,o.order_date,c.full_name
       ORDER BY o.order_date DESC,o.order_id DESC LIMIT $8`,
      [actor.orgId,input.from ?? null,input.to ?? null,input.customerId ?? null,input.productId ?? null,cursor?.date ?? null,cursor?.id ?? null,input.limit+1],
    ));
    const hasMore = result.rows.length > input.limit;
    const page = result.rows.slice(0,input.limit).map((r) => ({ orderId:String(r.order_id), orderDate:String(r.order_date), customer:String(r.full_name), total:String(r.total) }));
    const last = page.at(-1);
    const output = listOrdersOutput.parse({ orders:page, nextCursor:hasMore && last ? btoa(JSON.stringify({date:last.orderDate,id:last.orderId})) : null });
    return { content:[{type:"text",text:JSON.stringify(output)}], structuredContent:output };
  });

  server.registerTool("create_order", {
    description: "Create an order for a customer in your company. Product prices are copied into order items at creation time.",
    inputSchema:createOrderInput, outputSchema:createOrderOutput,
    annotations:{title:"Create Order",readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  }, async ({customerId,items},extra) => {
    const actor=getActor(extra); const orderId=`SO-${crypto.randomUUID()}`;
    const output=await forTenant(actor,async(client)=>{
      const customer=await tenantQuery(client,actor.orgId,"SELECT 1 FROM customers WHERE org_id=$1 AND customer_id=$2",[actor.orgId,customerId]);
      if (!customer.rowCount) throw new Error("Customer not found.");
      const ids=items.map(x=>x.productId);
      const products=await tenantQuery(client,actor.orgId,"SELECT product_id,list_price FROM products WHERE org_id=$1 AND product_id=ANY($2::uuid[])",[actor.orgId,ids]);
      const prices=new Map(products.rows.map(r=>[String(r.product_id),Number(r.list_price)]));
      if (prices.size!==new Set(ids).size) throw new Error("One or more products were not found.");
      await tenantQuery(client,actor.orgId,"INSERT INTO orders(org_id,order_id,customer_id,order_date) VALUES($1,$2,$3,current_date)",[actor.orgId,orderId,customerId]);
      let total=0;
      for (const [index,item] of items.entries()) { const price=prices.get(item.productId)!; total+=price*item.quantity;
        await tenantQuery(client,actor.orgId,"INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES($1,$2,$3,$4,$5,$6)",[actor.orgId,orderId,index+1,item.productId,item.quantity,price]); }
      return createOrderOutput.parse({orderId,itemCount:items.length,total:total.toFixed(2)});
    });
    return {content:[{type:"text",text:JSON.stringify(output)}],structuredContent:output};
  });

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
      const result = await forTenant(actor, async (client) => {
        const [flat, normalized] = await Promise.all([
          tenantQuery(client, actor.orgId, flatSql, [actor.orgId]),
          tenantQuery(client, actor.orgId, normalizedSql, [actor.orgId]),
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
