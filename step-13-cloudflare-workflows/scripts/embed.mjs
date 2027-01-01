import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { policies } from "./policies.mjs";
import { testVector } from "./test-embedding.mjs";

const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const envFile = await readFile(new URL("../.env", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(`${vars}\n${envFile}`.split(/\r?\n/).flatMap((line) => {
  const index = line.indexOf("=");
  return index < 0 ? [] : [[line.slice(0, index).trim(), line.slice(index + 1).trim()]];
}));
const value = (name) => process.env[name] || local[name];
const accountId = value("CLOUDFLARE_ACCOUNT_ID");
const token = value("WORKERS_AI_API_TOKEN");
const useTestEmbeddings = value("AP_EMBEDDINGS") === "test";
if (!useTestEmbeddings && (!accountId || !token)) throw new Error("Set CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .env or the environment.");

async function realEmbed(text) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(`Workers AI embedding failed: ${JSON.stringify(result)}`);
  const vectors = result.result?.data;
  if (!Array.isArray(vectors) || vectors.length !== text.length || vectors.some((vector) => !Array.isArray(vector) || vector.length !== 1024)) {
    throw new Error(`Workers AI returned invalid embeddings: expected ${text.length} vectors of 1024 numbers.`);
  }
  return vectors;
}

async function embed(text) {
  return useTestEmbeddings ? text.map(testVector) : realEmbed(text);
}

for (const [target, connectionString] of [["shared", value("DATABASE_URL")], ["enterprise", value("ENTERPRISE_DATABASE_URL")]]) {
  if (!connectionString) throw new Error(`Missing ${target} database connection string.`);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const policy of policies) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [policy.orgId]);
        for (const document of policy.documents) {
          const passages = document.rules.map((content, index) => ({ line: index + 1, content }));
          const vectors = await embed(passages.map(({ content }) => content));
          await client.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [policy.orgId, document.documentId]);
          await client.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)", [policy.orgId, document.documentId, document.title]);
          for (const [index, passage] of passages.entries()) {
            await client.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [policy.orgId, document.documentId, passage.line, passage.content, `[${vectors[index].join(",")}]`]);
          }
        }

        // Product search uses the same embedding model as policy search. Keep
        // the vectors in the tenant's products table so find_products can
        // search descriptions without introducing a second vector store.
        const products = await client.query(
          "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL AND length(trim(description)) > 0",
          [policy.orgId],
        );
        if (products.rows.length > 0) {
          const productVectors = await embed(products.rows.map((product) => product.description));
          for (const [index, product] of products.rows.entries()) {
            await client.query(
              "UPDATE products SET description_embedding = $1::vector WHERE org_id = $2 AND product_id = $3",
              [`[${productVectors[index].join(",")}]`, policy.orgId, product.product_id],
            );
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    console.log(`${target}: embedded policies and product descriptions with ${useTestEmbeddings ? "the deterministic test embedder" : "Workers AI bge-m3"}.`);
  } finally {
    await client.end();
  }
}
