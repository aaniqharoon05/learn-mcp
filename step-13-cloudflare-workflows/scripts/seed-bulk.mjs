import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { productCode, productDescription } from "./product-catalog.mjs";

/**
 * Idempotent bulk sales generator for one verified company (org_id).
 * Usage: npm run db:seed-bulk -- <org-id> [orders] [shared|enterprise]
 * Deterministic IDs make re-running safe (ON CONFLICT DO NOTHING).
 */
const orgId = process.argv[2]?.trim();
const orderCount = Number(process.argv[3] ?? 1200);
const target = process.argv[4] ?? "shared";
if (!orgId || orgId === "demo-stockroom") throw new Error("Pass a real company org_id (not demo-stockroom).");
if (!Number.isInteger(orderCount) || orderCount < 1 || orderCount > 20000) throw new Error("orders must be an integer between 1 and 20000.");
if (!["shared", "enterprise"].includes(target)) throw new Error("target must be shared or enterprise.");

const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(vars.split(/\r?\n/).map((line) => {
  const index = line.indexOf("=");
  return index < 0 ? ["", ""] : [line.slice(0, index).trim(), line.slice(index + 1).trim()];
}));
const key = target === "shared" ? "DATABASE_URL" : "ENTERPRISE_DATABASE_URL";
const connectionString = process.env[key] || local[key];
if (!connectionString) throw new Error(`Set ${key} in .dev.vars or the process environment.`);

function hash(text) {
  return createHash("sha256").update(text).digest();
}
function uuid(...parts) {
  const hex = hash(parts.join("|")).subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function rng(seed) {
  let state = hash(seed).readUInt32BE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(orgId);
const pick = (items) => items[Math.floor(rand() * items.length)];

const CUSTOMER_COUNT = 60;
const CATEGORY_COUNT = 8;
const PRODUCT_COUNT = 120;
const firstNames = ["Amina", "Bilal", "Sana", "Hassan", "Fatima", "Omar", "Zara", "Tariq", "Nadia", "Kamran", "Hira", "Usman"];
const lastNames = ["Rahman", "Khan", "Malik", "Iqbal", "Siddiqui", "Farooq", "Ahmed", "Ali", "Qureshi", "Butt"];
const cities = ["Lahore", "Karachi", "Islamabad", "Rawalpindi", "Faisalabad", "Multan", "Peshawar", "Quetta"];
const categoryNames = ["Beverages", "Pantry", "Cooking", "Snacks", "Dairy", "Household", "Breakfast", "Spices"];
const productNouns = ["Ceylon Tea", "Oat Crackers", "Olive Oil", "Citrus Juice", "Basmati Rice", "Almond Milk", "Honey Jar", "Coffee Beans", "Whole Wheat Flour", "Tomato Paste", "Sea Salt", "Pasta Pack", "Yogurt Cup", "Dish Soap", "Mango Jam", "Black Pepper", "Corn Flakes", "Lentil Bag", "Biscuit Tin", "Vinegar Bottle"];
const packSizes = ["250g", "500g", "1kg", "1L", "2L", "6-pack", "Family pack"];

const categories = Array.from({ length: CATEGORY_COUNT }, (_, i) => ({
  id: uuid(orgId, "category", i),
  name: categoryNames[i],
}));
const products = Array.from({ length: PRODUCT_COUNT }, (_, i) => ({
  id: uuid(orgId, "product", i),
  categoryId: categories[i % CATEGORY_COUNT].id,
  categoryName: categories[i % CATEGORY_COUNT].name,
  name: `${productNouns[i % productNouns.length]} ${packSizes[Math.floor(i / productNouns.length) % packSizes.length]} ${i + 1}`,
  description: productDescription(
    `${productNouns[i % productNouns.length]} ${packSizes[Math.floor(i / productNouns.length) % packSizes.length]} ${i + 1}`,
    categoryNames[i % CATEGORY_COUNT],
  ),
  code: productCode(i, categoryNames[i % CATEGORY_COUNT]),
  listPrice: Number((3 + (i % 29) * 1.45).toFixed(2)),
}));
const customers = Array.from({ length: CUSTOMER_COUNT }, (_, i) => ({
  id: uuid(orgId, "customer", i),
  fullName: `${firstNames[i % firstNames.length]} ${lastNames[Math.floor(i / firstNames.length) % lastNames.length]}`,
  email: `bulk-${orgId.slice(0, 6).toLowerCase()}-${i + 1}@customer.example`,
  city: cities[i % cities.length],
}));

const today = new Date();
const orders = [];
const orderItems = [];
const flatSales = [];
for (let i = 0; i < orderCount; i++) {
  // Slightly weight recent months so the monthly trend rises over the year.
  const monthOffset = Math.floor((1 - Math.pow(rand(), 0.8)) * 12);
  const day = 1 + Math.floor(rand() * 27);
  const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - monthOffset, day));
  const orderDate = date.toISOString().slice(0, 10);
  const orderId = `BULK-${orgId.slice(0, 6).toUpperCase()}-${String(i + 1).padStart(5, "0")}`;
  const customer = pick(customers);
  orders.push([orgId, orderId, customer.id, orderDate]);

  const lineCount = 1 + Math.floor(rand() * 4);
  const chosen = [];
  while (chosen.length < lineCount) {
    const product = pick(products);
    if (!chosen.some((line) => line.product.id === product.id)) chosen.push({ product, quantity: 1 + Math.floor(rand() * 20) });
  }
  chosen.forEach((line, index) => {
    orderItems.push([orgId, orderId, index + 1, line.product.id, line.quantity, line.product.listPrice.toFixed(2)]);
    flatSales.push([
      orgId, orderId, orderDate, customer.fullName, customer.email, customer.city,
      line.product.name, line.product.categoryName, line.product.listPrice.toFixed(2),
      line.quantity, (line.product.listPrice * line.quantity).toFixed(2),
    ]);
  });
}

async function insertBatched(client, table, columns, rows) {
  for (let start = 0; start < rows.length; start += 100) {
    const chunk = rows.slice(start, start + 100);
    const params = chunk.flat();
    if (params.length !== chunk.length * columns.length) throw new Error(`Row width mismatch for ${table}.`);
    const tuples = chunk.map((_, rowIndex) =>
      `(${columns.map((__, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`).join(",")})`,
    ).join(",");
    await client.query(
      `INSERT INTO ${table} (${columns.join(",")}) VALUES ${tuples} ON CONFLICT DO NOTHING`,
      params,
    );
  }
}

const client = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
client.on("error", (error) => console.error("step13_bulk_seed_client_error", { message: error.message }));
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await insertBatched(client, "categories", ["org_id", "category_id", "name"], categories.map((c) => [orgId, c.id, c.name]));
  await insertBatched(client, "products", ["org_id", "product_id", "category_id", "name", "list_price", "description", "product_code"], products.map((p) => [orgId, p.id, p.categoryId, p.name, p.listPrice.toFixed(2), p.description, p.code]));
  await insertBatched(client, "customers", ["org_id", "customer_id", "full_name", "email", "city"], customers.map((c) => [orgId, c.id, c.fullName, c.email, c.city]));
  await insertBatched(client, "orders", ["org_id", "order_id", "customer_id", "order_date"], orders);
  await insertBatched(client, "order_items", ["org_id", "order_id", "line_number", "product_id", "quantity", "unit_price"], orderItems);
  await insertBatched(client, "staging.flat_sales", ["org_id", "order_id", "order_date", "customer_name", "customer_email", "customer_city", "product_names", "category_name", "unit_price", "quantity", "line_total"], flatSales);
  await client.query("COMMIT");
  console.log(`Seeded ${orgId}: ${customers.length} customers, ${categories.length} categories, ${products.length} products, ${orders.length} orders, ${orderItems.length} order items, ${flatSales.length} flat rows.`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
