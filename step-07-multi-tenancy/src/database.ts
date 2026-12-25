import { Client } from "pg";
import { env } from "cloudflare:workers";
import type { RequestActor } from "./tenant.ts";
import { assertTenantScopedSql } from "./tenant-sql.ts";

const tenantClients = new WeakSet<Client>();

function logNeonError(event: string, error: unknown, phase?: string): void {
  const candidate = error && typeof error === "object" ? error as {
    code?: unknown;
    severity?: unknown;
    message?: unknown;
    stack?: unknown;
  } : {};
  const rawMessage = typeof candidate.message === "string" ? candidate.message : "Unknown Neon client error.";
  // Cloudflare's socket listener may reject while pg is closing the client after a completed request.
  // This is cleanup noise, not a failed database operation; real query errors are logged by the transaction catch.
  if (event === "client_event" && phase === "client_close" && rawMessage === "This socket has been closed.") return;
  const message = rawMessage
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[redacted database URL]")
    .replace(/(password|passwd|secret|token)=([^\s&]+)/gi, "$1=[redacted]")
    .slice(0, 500);
  const stack = typeof candidate.stack === "string"
    ? candidate.stack.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[redacted database URL]").slice(0, 1200)
    : undefined;
  const expectedCloseEvent = event === "client_event" && phase === "client_close" && rawMessage === "This socket has been closed.";
  const details = {
    event,
    phase,
    name: error instanceof Error ? error.name : "UnknownError",
    code: typeof candidate.code === "string" ? candidate.code : undefined,
    severity: typeof candidate.severity === "string" ? candidate.severity : undefined,
    message,
    stack,
    expectedCloseEvent,
  };
  if (expectedCloseEvent) {
    console.warn("step06_neon_client_close_event", details);
    return;
  }
  console.error("step06_neon_client_error", details);
}

export function tenantQuery<T extends Record<string, unknown> = Record<string, unknown>>(
  client: Client, orgId: string, sql: string, values: unknown[] = [],
) {
  if (!tenantClients.has(client)) throw new Error("Business SQL must run inside forTenant().");
  assertTenantScopedSql(sql, values, orgId);
  return client.query<T>(sql, values as never[]);
}

/** Run a tenant's work in one transaction; transaction-local state cannot leak through the pool. */
export async function forTenant<T>(
  actor: Pick<RequestActor, "orgId" | "databaseBindingName">,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const binding = actor.databaseBindingName === "HYPERDRIVE_SHARED"
    ? env.HYPERDRIVE_SHARED
    : env.HYPERDRIVE_ENTERPRISE;
  if (!binding?.connectionString) throw new Error(`Tenant database binding ${actor.databaseBindingName} is unavailable.`);
  const client = new Client({ connectionString: binding.connectionString, connectionTimeoutMillis: 10_000 });
  let connected = false;
  let phase = "connect";
  client.on("error", (error) => logNeonError("client_event", error, phase));
  try {
    await client.connect();
    connected = true;
    phase = "begin_transaction";
    await client.query("BEGIN");
    phase = "set_tenant";
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [actor.orgId]);
    tenantClients.add(client);
    phase = "business_query";
    const result = await work(client);
    phase = "commit";
    await client.query("COMMIT");
    return result;
  } catch (error) {
    logNeonError("tenant_transaction", error, phase);
    phase = "rollback";
    if (connected) {
      await client.query("ROLLBACK").catch((rollbackError: unknown) => logNeonError("rollback", rollbackError, phase));
    }
    throw error;
  } finally {
    phase = "client_close";
    tenantClients.delete(client);
    await client.end().catch((closeError: unknown) => logNeonError("client_close", closeError, phase));
  }
}
