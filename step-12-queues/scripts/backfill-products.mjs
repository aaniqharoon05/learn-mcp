import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { policies } from "./policies.mjs";
import { productCode, productDescription } from "./product-catalog.mjs";

// One-time idempotent backfill for products seeded before descriptions and
// product codes existed. Every org is handled in its own transaction with the
// tenant set explicitly, because products has FORCE ROW LEVEL SECURITY.
const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const envFile = await readFile(new URL("../.env", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(`${vars}\n${envFile}`.split(/\r?\n/).flatMap((line) => {
  const index = line.indexOf("=");
  return index < 0 ? [] : [[line.slice(0, index).trim(), line.slice(index + 1).trim()]];
}));
const value = (name) => process.env[name] || local[name];

for (const [target, connectionString] of [["shared", value("DATABASE_URL")], ["enterprise", value("ENTERPRISE_DATABASE_URL")]]) {
  if (!connectionString) throw new Error(`Missing ${target} database connection string.`);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const policy of policies) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [policy.orgId]);
        const result = await client.query(
          `SELECT p.product_id, p.name, p.description, p.product_code, c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
            WHERE p.org_id = $1
            ORDER BY p.name`,
          [policy.orgId],
        );
        let updated = 0;
        for (const [index, row] of result.rows.entries()) {
          if (row.description !== null && row.product_code !== null) continue;
          const suffix = String(row.name).match(/ (\d+)$/);
          const code = productCode(suffix ? Number(suffix[1]) - 1 : index, row.category_name ?? "Pantry");
          await client.query(
            `UPDATE products
                SET description = coalesce(description, $1),
                    product_code = coalesce(product_code, $2)
              WHERE org_id = $3 AND product_id = $4`,
            [productDescription(row.name, row.category_name ?? "Pantry"), code, policy.orgId, row.product_id],
          );
          updated++;
        }
        await client.query("COMMIT");
        if (updated > 0) console.log(`${target} ${policy.orgId}: backfilled ${updated} products.`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.end();
  }
}
