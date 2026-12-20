import { Client } from "pg";
import { env } from "cloudflare:workers";

/** Run one parameterized query against the step's Neon database. */
export async function withDatabase<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
  client.on("error", (error) => {
    console.error("step05_neon_client_error", { message: error.message });
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
