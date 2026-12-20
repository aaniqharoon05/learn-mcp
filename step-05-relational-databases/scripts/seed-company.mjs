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
client.on("error", (error) => console.error("step05_seed_client_error", { message: error.message }));
await client.connect();
try {
  await client.query("BEGIN");
  for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
    const columns = {
      customers: "customer_id, full_name, email, city",
      categories: "category_id, name",
      products: "product_id, category_id, name, list_price",
      orders: "order_id, customer_id, order_date",
      order_items: "order_id, line_number, product_id, quantity, unit_price",
    }[table];
    await client.query(
      `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2 ON CONFLICT DO NOTHING`,
      [orgId, "demo-stockroom"],
    );
  }
  await client.query("COMMIT");
  console.log("Copied demo sales into your company scope.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
