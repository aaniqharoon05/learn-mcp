import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { testVector } from "./test-embedding.mjs";

const DIMENSIONS = 1024;
const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const envFile = await readFile(new URL("../.env", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(`${vars}\n${envFile}`.split(/\r?\n/).flatMap((line) => {
  const index = line.indexOf("=");
  return index < 0 ? [] : [[line.slice(0, index).trim(), line.slice(index + 1).trim()]];
}));
const value = (name) => process.env[name] || local[name];
async function realVector(text) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${value("CLOUDFLARE_ACCOUNT_ID")}/ai/run/@cf/baai/bge-m3`, {
    method: "POST",
    headers: { Authorization: `Bearer ${value("WORKERS_AI_API_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: [text] }),
  });
  const result = await response.json();
  const vector = result.result?.data?.[0];
  if (!response.ok || !result.success || !Array.isArray(vector) || vector.length !== DIMENSIONS) throw new Error(`Workers AI evaluation failed: ${JSON.stringify(result)}`);
  return vector;
}

const questions = JSON.parse(await readFile(new URL("../evals/product-search.json", import.meta.url), "utf8"));
const useTest = process.env.AP_EMBEDDINGS === "test";
const database = value("DATABASE_URL");
if (!database) throw new Error("Set DATABASE_URL in .dev.vars or the environment.");
const client = new Client({ connectionString: database });
await client.connect();
let semanticHits = 0;
let keywordHits = 0;
let hybridHits = 0;
try {
  for (const question of questions) {
    const vector = useTest ? testVector(question.query) : await realVector(question.query);
    const literal = `[${vector.join(",")}]`;
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [question.company]);
    const semantic = await client.query(`SELECT product_code FROM products
      WHERE org_id = $1 AND description_embedding IS NOT NULL
      ORDER BY description_embedding <=> $2::vector LIMIT 3`, [question.company, literal]);
    const keyword = await client.query(`SELECT product_code FROM products
      WHERE org_id = $1 AND to_tsvector('simple', coalesce(product_code, '') || ' ' || name || ' ' || coalesce(description, '')) @@ websearch_to_tsquery('simple', $2)
      ORDER BY (product_code = $2) DESC LIMIT 3`, [question.company, question.query]);
    const hybrid = await client.query(`SELECT product_code FROM products
      WHERE org_id = $1 AND description_embedding IS NOT NULL
      ORDER BY (product_code = $2) DESC,
        to_tsvector('simple', coalesce(product_code, '') || ' ' || name || ' ' || coalesce(description, '')) @@ websearch_to_tsquery('simple', $2) DESC,
        description_embedding <=> $3::vector LIMIT 3`, [question.company, question.query, literal]);
    const has = (result) => result.rows.some((row) => row.product_code === question.expectedProductCode);
    if (has(semantic)) semanticHits++;
    if (has(keyword)) keywordHits++;
    if (has(hybrid)) hybridHits++;
    console.log(`${question.query} | semantic=${has(semantic)} keyword=${has(keyword)} hybrid=${has(hybrid)}`);
    await client.query("COMMIT");
  }
} finally {
  await client.end();
}
console.log(`Semantic: ${semanticHits}/${questions.length}`);
console.log(`Keyword: ${keywordHits}/${questions.length}`);
console.log(`Hybrid: ${hybridHits}/${questions.length}`);
