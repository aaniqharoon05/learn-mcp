import { readFile } from "node:fs/promises";
import { Client } from "pg";

const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const envFile = await readFile(new URL("../.env", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(`${vars}\n${envFile}`.split(/\r?\n/).flatMap((line) => {
  const index = line.indexOf("=");
  return index < 0 ? [] : [[line.slice(0, index).trim(), line.slice(index + 1).trim()]];
}));
const value = (name) => process.env[name] || local[name];
const vector = `[${Array(1024).fill(0).join(",")}]`;
const databases = [
  ["shared", value("DATABASE_URL"), "demo-stockroom"],
  ["enterprise", value("ENTERPRISE_DATABASE_URL"), "company-b"],
];

for (const [name, connectionString, orgId] of databases) {
  if (!connectionString) throw new Error(`Missing ${name} database connection string.`);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await client.query(`EXPLAIN (COSTS, FORMAT TEXT)
      SELECT d.document_id, p.line
      FROM policy_passages p
      JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $1 AND p.embedding IS NOT NULL
      ORDER BY p.embedding <=> $2::vector
      LIMIT 3`, [orgId, vector]);
    console.log(`\n${name} (${orgId}) policy search plan:`);
    console.log(result.rows.map((row) => row["QUERY PLAN"]).join("\n"));
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

console.log("\nLook for an Index Scan using policy_passages_embedding_hnsw_idx. A sequential scan can still be correct and faster for a small table; HNSW matters as passage volume makes exact scans expensive.");
