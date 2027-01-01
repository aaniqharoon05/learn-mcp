import type { Client } from "pg";
import { z } from "zod";
import type { AuthBindings } from "./auth.ts";
import { forTenant, tenantQuery } from "./database.ts";
import { orderImportMessageSchema, type OrderImportMessage } from "./imports.ts";
import type { TenantContext } from "./tenant.ts";

export type ImportQueueBindings = AuthBindings & {
  ORDER_IMPORTS: Queue<OrderImportMessage>;
};

type ImportActor = Pick<TenantContext, "orgId" | "databaseBindingName">;
type QueueMessage = Message<unknown>;

const validatedRowSchema = z.object({
  rowNumber: z.number().int().min(2),
  orderId: z.string().trim().min(1).max(120),
  orderDate: z.string().date(),
  customerEmail: z.string().trim().toLowerCase().email().max(200),
  productName: z.string().trim().min(1).max(200),
  quantity: z.string().trim().regex(/^[1-9]\d{0,4}$/, "quantity must be a whole number from 1 to 10000")
    .transform(Number).refine((value) => value <= 10000, "quantity must be at most 10000"),
}).strict();

export const importLookupSql = "SELECT import_id, started_by_user_id, status FROM imports WHERE org_id = $1 AND import_id = $2";
export const setImportProcessingSql = "UPDATE imports SET status = 'processing', updated_at = now() WHERE org_id = $1 AND import_id = $2 AND status = 'queued'";
export const refuseImportSql = "UPDATE imports SET status = 'refused', reason = $3, updated_at = now() WHERE org_id = $1 AND import_id = $2";

// Bulk statements keep one 50-row message to ~8 database round trips instead of ~250,
// so a consumer invocation finishes well inside Cloudflare's execution time limit.
export const claimImportRowsSql = `INSERT INTO import_rows (org_id, import_id, row_number, status)
  SELECT $1, $2, x.row_number, 'processing'
  FROM unnest($3::integer[]) AS x(row_number)
  ON CONFLICT (org_id, import_id, row_number) DO NOTHING
  RETURNING row_number`;
export const customerLookupSql = "SELECT email, customer_id FROM customers WHERE org_id = $1 AND email = ANY($2::text[])";
export const productLookupSql = "SELECT name, product_id, list_price FROM products WHERE org_id = $1 AND name = ANY($2::text[])";
export const insertOrdersSql = `INSERT INTO orders (org_id, order_id, customer_id, order_date)
  SELECT $1, x.order_id, x.customer_id, x.order_date
  FROM unnest($2::text[], $3::uuid[], $4::date[]) AS x(order_id, customer_id, order_date)
  ON CONFLICT (org_id, order_id) DO NOTHING
  RETURNING order_id`;
export const insertOrderItemsSql = `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
  SELECT $1, x.order_id, 1, x.product_id, x.quantity, x.unit_price
  FROM unnest($2::text[], $3::uuid[], $4::integer[], $5::numeric[]) AS x(order_id, product_id, quantity, unit_price)`;
export const succeedImportRowsSql = `UPDATE import_rows SET status = 'succeeded', order_id = u.order_id, reason = NULL, updated_at = now()
  FROM unnest($2::integer[], $3::text[]) AS u(row_number, order_id)
  WHERE org_id = $1 AND import_id = $4 AND import_rows.row_number = u.row_number`;
export const failImportRowsSql = `UPDATE import_rows SET status = 'failed', reason = u.reason, updated_at = now()
  FROM unnest($2::integer[], $3::text[]) AS u(row_number, reason)
  WHERE org_id = $1 AND import_id = $4 AND import_rows.row_number = u.row_number`;
export const dlqFailImportRowSql = `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
  VALUES ($1, $2, $3, 'failed', $4)
  ON CONFLICT (org_id, import_id, row_number) DO UPDATE
  SET status = 'failed', reason = EXCLUDED.reason, updated_at = now()
  WHERE import_rows.status <> 'succeeded'`;
export const finalizeImportSql = `UPDATE imports SET
    succeeded_rows = (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'succeeded'),
    failed_rows = (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed'),
    status = CASE
      WHEN (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status IN ('succeeded', 'failed')) >= total_rows
        THEN CASE WHEN (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed') > 0
          THEN 'completed_with_errors' ELSE 'completed' END
      ELSE 'processing' END,
    updated_at = now()
  WHERE org_id = $1 AND import_id = $2`;

/** Backoff for transient failures: 30s, 60s, 120s, capped at 5 minutes (well under the 24h max delay). */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(300, 30 * 2 ** Math.max(0, attempts - 1));
}

function shortReason(reason: string): string {
  return reason.slice(0, 300);
}

/** Resolve the company's database route and the starter's live membership from D1. */
async function resolveImportActor(
  workerEnv: ImportQueueBindings,
  envelope: OrderImportMessage["envelope"],
): Promise<{ actor: ImportActor | null; role: string | null }> {
  const route = await workerEnv.AUTH_DB.prepare(
    "SELECT tier, database_binding_name AS databaseBindingName FROM tenants WHERE org_id = ?1 LIMIT 1",
  ).bind(envelope.orgId).first<{ tier: string; databaseBindingName: string }>();
  if (!route || !(
    (route.tier === "shared" && route.databaseBindingName === "HYPERDRIVE_SHARED") ||
    (route.tier === "enterprise" && route.databaseBindingName === "HYPERDRIVE_ENTERPRISE")
  )) return { actor: null, role: null };

  const membership = await workerEnv.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
  ).bind(envelope.userId, envelope.orgId).first<{ role: string }>();
  return {
    actor: { orgId: envelope.orgId, databaseBindingName: route.databaseBindingName },
    role: membership?.role ?? null,
  };
}

/** One atomic transaction per message: claim rows, validate in bulk, insert orders, update counts. */
async function processMessageRows(
  client: Client,
  orgId: string,
  importId: string,
  rows: Readonly<OrderImportMessage["rows"]>,
): Promise<void> {
  await tenantQuery(client, orgId, setImportProcessingSql, [orgId, importId]);
  const claimed = await tenantQuery(client, orgId, claimImportRowsSql, [orgId, importId, rows.map((row) => row.rowNumber)]);
  const claimedNumbers = new Set(claimed.rows.map((row) => Number(row.row_number)));
  if (claimedNumbers.size === 0) {
    await tenantQuery(client, orgId, finalizeImportSql, [orgId, importId]);
    return; // Every row was already processed on an earlier delivery of this message.
  }

  const valid: Array<{
    rowNumber: number; orderId: string; orderDate: string;
    customerEmail: string; productName: string; quantity: number;
  }> = [];
  const failedReasons = new Map<number, string>();
  for (const row of rows) {
    if (!claimedNumbers.has(row.rowNumber)) continue;
    const parsed = validatedRowSchema.safeParse(row);
    if (!parsed.success) {
      failedReasons.set(row.rowNumber, shortReason(`Invalid row: ${parsed.error.issues[0]?.message ?? "invalid value"}`));
    } else {
      valid.push(parsed.data);
    }
  }

  const customers = valid.length
    ? await tenantQuery(client, orgId, customerLookupSql, [orgId, [...new Set(valid.map((row) => row.customerEmail))]])
    : { rows: [] };
  const customerIds = new Map(customers.rows.map((row) => [String(row.email), String(row.customer_id)]));

  const products = valid.length
    ? await tenantQuery(client, orgId, productLookupSql, [orgId, [...new Set(valid.map((row) => row.productName))]])
    : { rows: [] };
  const productsByName = new Map(products.rows.map((row) => [
    String(row.name),
    { productId: String(row.product_id), listPrice: String(row.list_price) },
  ]));

  const candidates: Array<{
    rowNumber: number; orderId: string; customerId: string; orderDate: string;
    productId: string; quantity: number; unitPrice: string;
  }> = [];
  for (const row of valid) {
    const customerId = customerIds.get(row.customerEmail);
    if (!customerId) {
      failedReasons.set(row.rowNumber, shortReason(`Unknown customer email: ${row.customerEmail}`));
      continue;
    }
    const product = productsByName.get(row.productName);
    if (!product) {
      failedReasons.set(row.rowNumber, shortReason(`Unknown product name: ${row.productName}`));
      continue;
    }
    candidates.push({
      rowNumber: row.rowNumber,
      orderId: row.orderId,
      customerId,
      orderDate: row.orderDate,
      productId: product.productId,
      quantity: row.quantity,
      unitPrice: product.listPrice,
    });
  }

  const insertedOrders = candidates.length
    ? await tenantQuery(client, orgId, insertOrdersSql, [
        orgId,
        candidates.map((row) => row.orderId),
        candidates.map((row) => row.customerId),
        candidates.map((row) => row.orderDate),
      ])
    : { rows: [] };
  const insertedOrderIds = new Set(insertedOrders.rows.map((row) => String(row.order_id)));

  const succeeded: Array<{ rowNumber: number; orderId: string }> = [];
  const items: typeof candidates = [];
  for (const candidate of candidates) {
    if (!insertedOrderIds.has(candidate.orderId)) {
      failedReasons.set(candidate.rowNumber, shortReason(`Order ID already exists for this company: ${candidate.orderId}`));
      continue;
    }
    succeeded.push({ rowNumber: candidate.rowNumber, orderId: candidate.orderId });
    items.push(candidate);
  }

  if (items.length) {
    // The agreed unit price comes from the catalogue, never from the CSV.
    await tenantQuery(client, orgId, insertOrderItemsSql, [
      orgId,
      items.map((row) => row.orderId),
      items.map((row) => row.productId),
      items.map((row) => row.quantity),
      items.map((row) => row.unitPrice),
    ]);
    await tenantQuery(client, orgId, succeedImportRowsSql, [
      orgId,
      succeeded.map((row) => row.rowNumber),
      succeeded.map((row) => row.orderId),
      importId,
    ]);
  }
  if (failedReasons.size) {
    await tenantQuery(client, orgId, failImportRowsSql, [orgId, [...failedReasons.keys()], [...failedReasons.values()], importId]);
  }
  await tenantQuery(client, orgId, finalizeImportSql, [orgId, importId]);
}

export async function handleOrderImportMessage(message: QueueMessage, workerEnv: ImportQueueBindings): Promise<void> {
  const parsed = orderImportMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    // Retrying a malformed message cannot fix it.
    console.warn("step13_import_message_invalid", { messageId: message.id, attempts: message.attempts });
    message.ack();
    return;
  }
  const { importId, envelope, rows } = parsed.data;

  let resolved: Awaited<ReturnType<typeof resolveImportActor>>;
  try {
    resolved = await resolveImportActor(workerEnv, envelope);
  } catch (error) {
    console.error("step13_import_tenant_lookup_failed", { importId, messageId: message.id, attempts: message.attempts, error });
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    return;
  }
  const { actor, role } = resolved;
  if (!actor) {
    console.error("step13_import_route_missing", { importId, messageId: message.id, orgId: envelope.orgId });
    message.ack();
    return;
  }

  // A removed or demoted starter must not keep importing orders, even mid-run.
  if (role !== "admin") {
    try {
      await forTenant(actor, (client) => tenantQuery(client, actor.orgId, refuseImportSql, [
        actor.orgId,
        importId,
        "The user who started this import is no longer a company admin.",
      ]));
      console.warn("step13_import_refused_membership", { importId, messageId: message.id, orgId: actor.orgId, userId: envelope.userId });
      message.ack();
    } catch (error) {
      console.error("step13_import_refuse_failed", { importId, messageId: message.id, attempts: message.attempts, error });
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
    return;
  }

  try {
    const importState = await forTenant(actor, (client) =>
      tenantQuery(client, actor.orgId, importLookupSql, [actor.orgId, importId]));
    const record = importState.rows[0];
    if (!record || String(record.started_by_user_id) !== envelope.userId || ["refused", "failed"].includes(String(record.status))) {
      console.warn("step13_import_skipped", { importId, messageId: message.id, orgId: actor.orgId });
      message.ack();
      return;
    }

    await forTenant(actor, (client) => processMessageRows(client, actor.orgId, importId, rows));
    message.ack();
  } catch (error) {
    // Transient database or connector failure: retry with backoff until maxRetries, then the DLQ takes over.
    console.error("step13_import_message_retry", { importId, messageId: message.id, attempts: message.attempts, orgId: actor.orgId, error });
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  }
}

export async function handleOrderImportDlqMessage(message: QueueMessage, workerEnv: ImportQueueBindings): Promise<void> {
  const parsed = orderImportMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    console.warn("step13_import_dlq_invalid", { messageId: message.id, attempts: message.attempts });
    message.ack();
    return;
  }
  const { importId, envelope, rows } = parsed.data;

  let route: { tier: string; databaseBindingName: string } | null;
  try {
    route = await workerEnv.AUTH_DB.prepare(
      "SELECT tier, database_binding_name AS databaseBindingName FROM tenants WHERE org_id = ?1 LIMIT 1",
    ).bind(envelope.orgId).first<{ tier: string; databaseBindingName: string }>();
  } catch (error) {
    console.error("step13_import_dlq_route_failed", { importId, messageId: message.id, attempts: message.attempts, error });
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    return;
  }
  if (!route || !(
    (route.tier === "shared" && route.databaseBindingName === "HYPERDRIVE_SHARED") ||
    (route.tier === "enterprise" && route.databaseBindingName === "HYPERDRIVE_ENTERPRISE")
  )) {
    console.error("step13_import_dlq_route_missing", { importId, messageId: message.id, orgId: envelope.orgId });
    message.ack();
    return;
  }
  const actor: ImportActor = { orgId: envelope.orgId, databaseBindingName: route.databaseBindingName };
  const reason = `Moved to the dead-letter queue after ${message.attempts} delivery attempt(s); this row was not imported.`;

  try {
    await forTenant(actor, async (client) => {
      // RLS limits this lookup to the company named in the envelope.
      const importState = await tenantQuery(client, actor.orgId, importLookupSql, [actor.orgId, importId]);
      const record = importState.rows[0];
      if (!record || String(record.started_by_user_id) !== envelope.userId) return;
      for (const row of rows) {
        await tenantQuery(client, actor.orgId, dlqFailImportRowSql, [actor.orgId, importId, row.rowNumber, reason]);
      }
      await tenantQuery(client, actor.orgId, finalizeImportSql, [actor.orgId, importId]);
    });
    message.ack();
  } catch (error) {
    console.error("step13_import_dlq_retry", { importId, messageId: message.id, attempts: message.attempts, error });
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  }
}
