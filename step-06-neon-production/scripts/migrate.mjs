import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";

const root = new URL("../", import.meta.url);
const varsPath = new URL("../.dev.vars", import.meta.url);
const migrationsPath = new URL("../db/migrations/", import.meta.url);

// Use an owner connection for migrations; the Worker connects through Hyperdrive as stockroom_connector.
// For a local run, read the git-ignored .dev.vars without printing its value.
let connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  const vars = await readFile(varsPath, "utf8").catch(() => "");
  connectionString = vars
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("DATABASE_URL="))
    ?.slice("DATABASE_URL=".length)
    .trim();
}
if (!connectionString) {
  throw new Error("Set DATABASE_URL in .dev.vars or the process environment before migrating.");
}

const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
client.on("error", (error) => {
  console.error("step06_migration_client_error", { message: error.message });
});

await client.connect();
try {
  await client.query("CREATE SCHEMA IF NOT EXISTS bootcamp");
  await client.query(`
    CREATE TABLE IF NOT EXISTS bootcamp.schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationsPath)).filter((name) => /^\d{3}_.+\.sql$/.test(name)).sort();
  for (const filename of files) {
    const prior = await client.query("SELECT 1 FROM bootcamp.schema_migrations WHERE version = $1", [filename]);
    if (prior.rowCount) continue;

    const sql = await readFile(new URL(filename, migrationsPath), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO bootcamp.schema_migrations (version) VALUES ($1)", [filename]);
      await client.query("COMMIT");
      console.log(`Applied ${filename}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  console.log(`Checked ${files.length} migration(s).`);
} finally {
  await client.end();
}
