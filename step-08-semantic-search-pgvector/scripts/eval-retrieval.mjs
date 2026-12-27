import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { testVector } from "./test-embedding.mjs";

const DIMENSIONS = 1024;
const threshold = Number(process.env.RETRIEVAL_THRESHOLD ?? "0.5");
const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const envFile = await readFile(new URL("../.env", import.meta.url), "utf8").catch(() => "");
const local = Object.fromEntries(`${vars}\n${envFile}`.split(/\r?\n/).flatMap((line) => {
  const index = line.indexOf("=");
  return index < 0 ? [] : [[line.slice(0, index).trim(), line.slice(index + 1).trim()]];
}));
const value = (name) => process.env[name] || local[name];

async function realVector(text) {
  const accountId = value("CLOUDFLARE_ACCOUNT_ID");
  const token = value("WORKERS_AI_API_TOKEN");
  if (!accountId || !token) throw new Error("Real evaluation needs CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN.");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ text: [text] }),
  });
  const result = await response.json();
  const vector = result.result?.data?.[0];
  if (!response.ok || !result.success || !Array.isArray(vector) || vector.length !== DIMENSIONS) throw new Error(`Workers AI evaluation failed: ${JSON.stringify(result)}`);
  return vector;
}

const questions = JSON.parse(await readFile(new URL("../evals/retrieval.json", import.meta.url), "utf8"));
const useTest = process.env.AP_EMBEDDINGS === "test";
const databases = { "demo-stockroom": value("DATABASE_URL"), "company-b": value("ENTERPRISE_DATABASE_URL") };
const clients = new Map();
for (const url of new Set(Object.values(databases))) {
  if (!url) throw new Error("Set DATABASE_URL and ENTERPRISE_DATABASE_URL in .dev.vars or the environment.");
  const client = new Client({ connectionString: url });
  await client.connect();
  clients.set(url, client);
}

let found = 0;
let answerable = 0;
let abstained = 0;
let abstainExpected = 0;
try {
  for (const question of questions) {
    const vector = useTest ? testVector(question.query) : await realVector(question.query);
    const client = clients.get(databases[question.company]);
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [question.company]);
      const result = await client.query(`SELECT d.document_id AS document, p.line,
          1 - (p.embedding <=> $2::vector) AS similarity
        FROM policy_passages p
        JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
        WHERE p.org_id = $1 AND p.embedding IS NOT NULL
        ORDER BY p.embedding <=> $2::vector LIMIT 3`, [question.company, `[${vector.join(",")}]`]);
      const rows = result.rows.map((row) => ({ ...row, line: Number(row.line), similarity: Number(row.similarity) }));
      const accepted = rows.filter((row) => row.similarity >= threshold);
      if (question.expected === "abstain") {
        abstainExpected++;
        if (accepted.length === 0) abstained++;
      } else {
        answerable++;
        if (accepted.some((row) => row.document === question.expected.document && row.line === question.expected.line)) found++;
      }
      console.log(`${question.company} | ${question.expected === "abstain" ? "abstain" : `${question.expected.document}:${question.expected.line}`} | ${accepted.length ? `${accepted[0].document}:${accepted[0].line}` : "abstained"}`);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  }
} finally { await Promise.all([...clients.values()].map((client) => client.end())); }

console.log(`Found in top three: ${found}/${answerable}`);
console.log(`Correct abstentions: ${abstained}/${abstainExpected}`);
if (found < answerable || abstained < abstainExpected) process.exitCode = 1;
