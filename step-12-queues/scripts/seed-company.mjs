import { Client } from "pg";
import { readFile } from "node:fs/promises";

const orgId = process.argv[2]?.trim();
if (!orgId) throw new Error("Pass the signed-in company's org_id as the first argument.");
if (orgId === "demo-stockroom") throw new Error("Choose your own company ID, not the demo company.");

let connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
  connectionString = vars.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("DATABASE_URL="))
    ?.slice("DATABASE_URL=".length).trim();
}
if (!connectionString) throw new Error("Set DATABASE_URL in .dev.vars or the process environment.");

const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
client.on("error", () => console.error("step06_seed_client_error"));
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", ["demo-stockroom"]);
  const demoRows = {};
  for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
    const columns = {
      customers: "customer_id, full_name, email, city",
      categories: "category_id, name",
      products: "product_id, category_id, name, list_price",
      orders: "order_id, customer_id, order_date",
      order_items: "order_id, line_number, product_id, quantity, unit_price",
    }[table];
    const result = await client.query(`SELECT ${columns} FROM ${table} WHERE org_id = $1`, ["demo-stockroom"]);
    demoRows[table] = { columns, rows: result.rows };
  }
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  for (const [table, data] of Object.entries(demoRows)) {
    const columns = data.columns.split(", ");
    for (const row of data.rows) {
      const values = columns.map((column) => row[column]);
      const placeholders = values.map((_, i) => `$${i + 2}`).join(", ");
      await client.query(
        `INSERT INTO ${table} (org_id, ${data.columns}) VALUES ($1, ${placeholders}) ON CONFLICT DO NOTHING`,
        [orgId, ...values],
      );
    }
  }
  await client.query("COMMIT");
  console.log("Copied demo sales into your company scope.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
