import { readFile, readdir } from "node:fs/promises";
import { Client } from "pg";

const varsPath = new URL("../.dev.vars", import.meta.url);
const migrationsPath = new URL("../db/migrations/", import.meta.url);
const vars = await readFile(varsPath, "utf8").catch(() => "");
const local = Object.fromEntries(vars.split(/\r?\n/).map((line) => {
  const index = line.indexOf("=");
  return index < 0 ? ["", ""] : [line.slice(0, index).trim(), line.slice(index + 1).trim()];
}));
const targets = [
  ["shared", process.env.DATABASE_URL || local.DATABASE_URL],
  ["enterprise", process.env.ENTERPRISE_DATABASE_URL || local.ENTERPRISE_DATABASE_URL],
];
if (targets.some(([, url]) => !url)) throw new Error("Set DATABASE_URL and ENTERPRISE_DATABASE_URL in .dev.vars or the process environment.");

const files = (await readdir(migrationsPath)).filter((name) => /^\d{3}_.+\.sql$/.test(name)).sort();
for (const [target, connectionString] of targets) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  client.on("error", (error) => console.error(`step07_${target}_migration_client_error`, { message: error.message }));
  await client.connect();
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS bootcamp");
    await client.query(`CREATE TABLE IF NOT EXISTS bootcamp.schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const filename of files) {
      const prior = await client.query("SELECT 1 FROM bootcamp.schema_migrations WHERE version = $1", [filename]);
      if (prior.rowCount) continue;
      const sql = await readFile(new URL(filename, migrationsPath), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO bootcamp.schema_migrations (version) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        console.log(`${target}: applied ${filename}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    console.log(`${target}: checked ${files.length} migration(s).`);
  } finally {
    await client.end();
  }
}
