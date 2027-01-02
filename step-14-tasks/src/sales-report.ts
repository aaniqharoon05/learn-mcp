import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import type { AuthBindings } from "./auth.ts";
import { forTenant, tenantQuery } from "./database.ts";
import type { TenantContext, TenantEnvelope } from "./tenant.ts";

export const SALES_REPORT_APPROVAL_EVENT = "report-approved";
export const SALES_REPORT_CONFIRM_EVENT = "report-confirm";
export const REPORT_CANCEL_EVENT = "report-cancel";
export const SALES_REPORT_APPROVAL_TIMEOUT = "24 hours";
export const REPORT_PAGE_SIZE = 500;
export const MAX_CONFIRMED_MONTHS = 36;
export const MAX_REPORT_PAGES = 40;
const TOP_BUCKETS = 20;

/** Transient Neon/Hyperdrive errors are worth retrying; each step stays short. */
const DB_STEP_CONFIG = {
  retries: { limit: 5, delay: "5 seconds", backoff: "exponential" },
  timeout: "5 minutes",
} as const;

export const salesReportParamsSchema = z.object({
  reportId: z.string().uuid(),
  // Optional larger window, only set after the client confirmed the size.
  months: z.number().int().min(1).max(MAX_CONFIRMED_MONTHS).optional(),
  // Step 7 envelope from the verified token: no tokens, roles or passwords in run state.
  envelope: z.object({
    orgId: z.string().min(1).max(500),
    userId: z.string().min(1).max(500),
    requestId: z.string().min(1).max(500),
  }).strict(),
}).strict();
export type SalesReportParams = z.infer<typeof salesReportParamsSchema>;

export type SalesReportEnv = AuthBindings;
export type ReportActor = Pick<TenantContext, "orgId" | "databaseBindingName">;
export type ReportStatus = "queued" | "running" | "awaiting_approval" | "published" | "expired" | "refused" | "failed";

export const summarySchema = z.object({
  periodStart: z.string().date(),
  periodEnd: z.string().date(),
  totals: z.object({ orderCount: z.number().int(), units: z.number().int(), revenue: z.number() }),
  monthly: z.array(z.object({ month: z.string(), orders: z.number().int(), revenue: z.number() })),
  topProducts: z.array(z.object({ productName: z.string(), units: z.number().int(), revenue: z.number() })),
  topCustomers: z.array(z.object({ customerName: z.string(), orders: z.number().int(), revenue: z.number() })),
  pageCount: z.number().int(),
});
export type ReportSummary = z.infer<typeof summarySchema>;

const reportPageSchema = z.object({
  hasMore: z.boolean(),
  orderCount: z.number().int(),
  revenue: z.string(),
  units: z.number().int(),
  monthly: z.array(z.object({ month: z.string(), orders: z.number().int(), revenue: z.string() })),
  byProduct: z.array(z.object({ productName: z.string(), units: z.number().int(), revenue: z.string() })),
  byCustomer: z.array(z.object({ customerName: z.string(), orders: z.number().int(), revenue: z.string() })),
  lastOrderDate: z.string().nullable(),
  lastOrderId: z.string().nullable(),
});
export type ReportPageResult = z.infer<typeof reportPageSchema>;

export const approvalEventSchema = z.object({
  approverUserId: z.string().min(1).max(500),
  requestId: z.string().min(1).max(500),
}).strict();
export type SalesReportApprovalEvent = z.infer<typeof approvalEventSchema>;

export const confirmationEventSchema = z.object({
  approvedByUserId: z.string().min(1).max(500),
  requestId: z.string().min(1).max(500),
  months: z.number().int().min(13).max(MAX_CONFIRMED_MONTHS),
}).strict();
export type ConfirmationEvent = z.infer<typeof confirmationEventSchema>;

export const confirmationCancelEventSchema = z.object({
  reason: z.string().min(1).max(300),
}).strict();
export type ConfirmationCancelEvent = z.infer<typeof confirmationCancelEventSchema>;

type OrderCursor = { orderDate: string; orderId: string };
type ReportContext = ReportActor & {
  startedByUserId: string;
  periodStart: string;
  periodEnd: string;
  periodEndExclusive: string;
};

export const insertReportSql = `INSERT INTO reports (org_id, report_id, started_by_user_id, status, current_step)
  VALUES ($1, $2, $3, 'running', 'resolve-tenant')
  ON CONFLICT (org_id, report_id) DO NOTHING`;
export const getReportRowSql = `SELECT status, current_step, started_by_user_id, approved_by_user_id, summary, reason
  FROM reports WHERE org_id = $1 AND report_id = $2`;
export const updateReportProgressSql = `UPDATE reports SET status = $3, current_step = $4, reason = $5, updated_at = now()
  WHERE org_id = $1 AND report_id = $2`;
export const saveReportSummarySql = `UPDATE reports SET status = $3, current_step = $4, summary = $5::jsonb, reason = NULL, updated_at = now()
  WHERE org_id = $1 AND report_id = $2`;
export const publishReportSql = `UPDATE reports SET status = 'published', current_step = 'complete', approved_by_user_id = $3,
  published_at = now(), reason = NULL, updated_at = now()
  WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`;
export const refuseReportSql = `UPDATE reports SET status = 'refused', current_step = 'refused', reason = $3, updated_at = now()
  WHERE org_id = $1 AND report_id = $2`;
export const expireReportSql = `UPDATE reports SET status = 'expired', current_step = 'expired', reason = $3, updated_at = now()
  WHERE org_id = $1 AND report_id = $2`;

/** Keyset pagination over one year of orders, aggregated per page so step state stays small. */
export const readOrdersPageSql = `WITH fetched AS (
    SELECT o.org_id, o.order_id, o.order_date, o.customer_id
    FROM orders o
    WHERE o.org_id = $1
      AND o.order_date >= $2::date
      AND o.order_date < $3::date
      AND (o.order_date, o.order_id) > ($4::date, $5::text)
    ORDER BY o.order_date, o.order_id
    LIMIT $6
  ), ranked AS (
    SELECT *, row_number() OVER (ORDER BY order_date, order_id) AS rn FROM fetched
  ), page_orders AS (
    SELECT org_id, order_id, order_date, customer_id FROM ranked WHERE rn <= $7
  ), page_lines AS (
    SELECT po.order_date, po.order_id, c.full_name AS "customerName",
           p.name AS "productName", oi.quantity, oi.unit_price,
           (oi.quantity * oi.unit_price) AS line_total
    FROM page_orders po
    JOIN order_items oi ON oi.org_id = po.org_id AND oi.order_id = po.order_id
    JOIN products p ON p.org_id = po.org_id AND p.product_id = oi.product_id
    JOIN customers c ON c.org_id = po.org_id AND c.customer_id = po.customer_id
  )
  SELECT
    EXISTS (SELECT 1 FROM ranked WHERE rn > $7) AS "hasMore",
    (SELECT count(*)::int FROM page_orders) AS "orderCount",
    (SELECT coalesce(sum(line_total), 0)::text FROM page_lines) AS "revenue",
    (SELECT coalesce(sum(quantity), 0)::int FROM page_lines) AS "units",
    (SELECT coalesce(jsonb_agg(b), '[]'::jsonb) FROM (
      SELECT to_char(order_date, 'YYYY-MM') AS "month",
             count(DISTINCT order_id)::int AS "orders",
             sum(line_total)::text AS "revenue"
      FROM page_lines GROUP BY 1 ORDER BY 1
    ) AS b) AS "monthly",
    (SELECT coalesce(jsonb_agg(b), '[]'::jsonb) FROM (
      SELECT "productName", sum(quantity)::int AS "units", sum(line_total)::text AS "revenue"
      FROM page_lines GROUP BY 1 ORDER BY 2 DESC, 1
    ) AS b) AS "byProduct",
    (SELECT coalesce(jsonb_agg(b), '[]'::jsonb) FROM (
      SELECT "customerName", count(DISTINCT order_id)::int AS "orders", sum(line_total)::text AS "revenue"
      FROM page_lines GROUP BY 1 ORDER BY 2 DESC, 1
    ) AS b) AS "byCustomer",
    (SELECT max(order_date)::text FROM page_orders) AS "lastOrderDate",
    (SELECT max(order_id) FROM page_orders) AS "lastOrderId"`;

export function reportWindow(months: number, now: Date = new Date()): {
  periodStart: string; periodEnd: string; periodEndExclusive: string;
} {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  const start = new Date(Date.UTC(year, month, day));
  start.setUTCMonth(start.getUTCMonth() - months);
  return {
    periodStart: start.toISOString().slice(0, 10),
    periodEnd: now.toISOString().slice(0, 10),
    periodEndExclusive: new Date(Date.UTC(year, month, day + 1)).toISOString().slice(0, 10),
  };
}

/** Counts orders in the candidate window so the confirmation form can state its real size. */
export const countOrdersInWindowSql = `SELECT count(*)::int AS "orderCount"
  FROM orders WHERE org_id = $1 AND order_date >= $2::date AND order_date < $3::date`;

/** Re-reads the company route and the starter's live membership from D1 on every run. */
async function resolveReportTenant(
  workerEnv: SalesReportEnv,
  envelope: TenantEnvelope,
  reportId: string,
  months: number,
): Promise<ReportContext> {
  const route = await workerEnv.AUTH_DB.prepare(
    "SELECT tier, database_binding_name AS databaseBindingName FROM tenants WHERE org_id = ?1 LIMIT 1",
  ).bind(envelope.orgId).first<{ tier: string; databaseBindingName: string }>();
  if (!route || !(
    (route.tier === "shared" && route.databaseBindingName === "HYPERDRIVE_SHARED") ||
    (route.tier === "enterprise" && route.databaseBindingName === "HYPERDRIVE_ENTERPRISE")
  )) {
    throw new NonRetryableError("Company database routing is not configured for this report.");
  }

  const membership = await workerEnv.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
  ).bind(envelope.userId, envelope.orgId).first<{ role: string }>();
  if (!membership || (membership.role !== "member" && membership.role !== "admin")) {
    throw new NonRetryableError("The user who started this report is no longer a member of the company.");
  }

  const actor: ReportActor = {
    orgId: envelope.orgId,
    databaseBindingName: route.databaseBindingName as ReportActor["databaseBindingName"],
  };
  // Upsert by primary key so a replay or a retried step never creates a second report row.
  await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, insertReportSql, [actor.orgId, reportId, envelope.userId]));
  return { ...actor, startedByUserId: envelope.userId, ...reportWindow(months) };
}

/** Re-reads live D1 membership and routing right before the consequential publish. */
export async function checkApprovalAuthority(
  workerEnv: SalesReportEnv,
  orgId: string,
  approverUserId: string,
  starterUserId: string,
): Promise<{ ok: true; actor: ReportActor } | { ok: false; actor: ReportActor | null; reason: string }> {
  const route = await workerEnv.AUTH_DB.prepare(
    "SELECT tier, database_binding_name AS databaseBindingName FROM tenants WHERE org_id = ?1 LIMIT 1",
  ).bind(orgId).first<{ tier: string; databaseBindingName: string }>();
  if (!route || !(
    (route.tier === "shared" && route.databaseBindingName === "HYPERDRIVE_SHARED") ||
    (route.tier === "enterprise" && route.databaseBindingName === "HYPERDRIVE_ENTERPRISE")
  )) {
    return { ok: false, actor: null, reason: "Publication refused: company database routing is no longer configured." };
  }
  const actor: ReportActor = {
    orgId,
    databaseBindingName: route.databaseBindingName as ReportActor["databaseBindingName"],
  };
  const approver = await workerEnv.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
  ).bind(approverUserId, orgId).first<{ role: string }>();
  if (approver?.role !== "admin") {
    return { ok: false, actor, reason: "Publication refused: the approver is no longer an admin of this company." };
  }
  const starter = await workerEnv.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
  ).bind(starterUserId, orgId).first<{ role: string }>();
  if (!starter || (starter.role !== "member" && starter.role !== "admin")) {
    return { ok: false, actor, reason: "Publication refused: the user who started this report is no longer a member of this company." };
  }
  return { ok: true, actor };
}

async function readOrdersPage(
  actor: ReportActor,
  reportId: string,
  periodStart: string,
  periodEndExclusive: string,
  cursor: OrderCursor | null,
  pageNumber: number,
): Promise<ReportPageResult> {
  // Hyperdrive connections must be created inside the step, not reused across steps.
  return await forTenant(actor, async (client) => {
    await tenantQuery(client, actor.orgId, updateReportProgressSql, [
      actor.orgId, reportId, "running", `read-orders-page-${pageNumber}`, null,
    ]);
    const result = await tenantQuery(client, actor.orgId, readOrdersPageSql, [
      actor.orgId,
      periodStart,
      periodEndExclusive,
      cursor?.orderDate ?? "0001-01-01",
      cursor?.orderId ?? "",
      REPORT_PAGE_SIZE + 1,
      REPORT_PAGE_SIZE,
    ]);
    return reportPageSchema.parse(result.rows[0]);
  });
}

export async function saveReportSummary(
  actor: ReportActor,
  reportId: string,
  summary: ReportSummary,
): Promise<void> {
  await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, saveReportSummarySql, [
      actor.orgId, reportId, "awaiting_approval", "awaiting_approval", JSON.stringify(summary),
    ]));
}

export async function expireReport(actor: ReportActor, reportId: string, reason: string): Promise<void> {
  await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, expireReportSql, [actor.orgId, reportId, reason]));
}

export async function refuseReport(actor: ReportActor, reportId: string, reason: string): Promise<void> {
  await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, refuseReportSql, [actor.orgId, reportId, reason]));
}

const moneyToCents = (value: string): number => Math.round(Number(value) * 100);
const centsToMoney = (cents: number): number => Math.round(cents) / 100;

/** Pure reduction of the saved page results: same pages always give the same summary. */
export function buildReportSummary(
  pages: readonly ReportPageResult[],
  periodStart: string,
  periodEnd: string,
): ReportSummary {
  const totals = { orders: 0, units: 0, revenueCents: 0 };
  const monthly = new Map<string, { month: string; orders: number; revenueCents: number }>();
  const products = new Map<string, { productName: string; units: number; revenueCents: number }>();
  const customers = new Map<string, { customerName: string; orders: number; revenueCents: number }>();

  for (const page of pages) {
    totals.orders += page.orderCount;
    totals.units += page.units;
    totals.revenueCents += moneyToCents(page.revenue);
    for (const row of page.monthly) {
      const entry = monthly.get(row.month) ?? { month: row.month, orders: 0, revenueCents: 0 };
      entry.orders += row.orders;
      entry.revenueCents += moneyToCents(row.revenue);
      monthly.set(row.month, entry);
    }
    for (const row of page.byProduct) {
      const entry = products.get(row.productName) ?? { productName: row.productName, units: 0, revenueCents: 0 };
      entry.units += row.units;
      entry.revenueCents += moneyToCents(row.revenue);
      products.set(row.productName, entry);
    }
    for (const row of page.byCustomer) {
      const entry = customers.get(row.customerName) ?? { customerName: row.customerName, orders: 0, revenueCents: 0 };
      entry.orders += row.orders;
      entry.revenueCents += moneyToCents(row.revenue);
      customers.set(row.customerName, entry);
    }
  }

  const summary = {
    periodStart,
    periodEnd,
    totals: { orderCount: totals.orders, units: totals.units, revenue: centsToMoney(totals.revenueCents) },
    monthly: [...monthly.values()]
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((row) => ({ month: row.month, orders: row.orders, revenue: centsToMoney(row.revenueCents) })),
    topProducts: [...products.values()]
      .sort((a, b) => b.revenueCents - a.revenueCents || a.productName.localeCompare(b.productName))
      .slice(0, TOP_BUCKETS)
      .map((row) => ({ productName: row.productName, units: row.units, revenue: centsToMoney(row.revenueCents) })),
    topCustomers: [...customers.values()]
      .sort((a, b) => b.revenueCents - a.revenueCents || a.customerName.localeCompare(b.customerName))
      .slice(0, TOP_BUCKETS)
      .map((row) => ({ customerName: row.customerName, orders: row.orders, revenue: centsToMoney(row.revenueCents) })),
    pageCount: pages.length,
  };
  return summarySchema.parse(summary);
}

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<SalesReportEnv, SalesReportParams> {
  async run(event: Readonly<WorkflowEvent<SalesReportParams>>, step: WorkflowStep) {
    const params = salesReportParamsSchema.parse(event.payload);
    const { reportId, envelope, months = 12 } = params;

    // Step 1: resolve the company route and live starter membership, and save the window.
    const context = await step.do("resolve-tenant", DB_STEP_CONFIG, async () =>
      await resolveReportTenant(this.env, envelope, reportId, months));

    // For a report above 12 months, hibernate until tasks/update delivers the
    // user's confirmation. The task surfaces input_required with an elicitation
    // form while this step waits; no CPU is used during the wait.
    if (months > 12) {
      await step.do("await-large-report-confirm", DB_STEP_CONFIG, async () => {
        await forTenant(context, (client) =>
          tenantQuery(client, context.orgId, updateReportProgressSql, [
            context.orgId, reportId, "running", "await-large-report-confirm", null,
          ]));
        return { awaiting: true };
      });
      try {
        const received = await step.waitForEvent<ConfirmationEvent>("await-initial-confirm", {
          type: SALES_REPORT_CONFIRM_EVENT,
          timeout: SALES_REPORT_APPROVAL_TIMEOUT,
        });
        const confirmation = confirmationEventSchema.parse(received.payload);
        // Authority is re-checked right after the wait: the user may have been
        // removed from the company while the form was open.
        const authorized = await checkApprovalAuthority(
          this.env, context.orgId, confirmation.approvedByUserId, context.startedByUserId,
        );
        if (!authorized.ok) {
          if (authorized.actor) await refuseReport(authorized.actor, reportId, authorized.reason);
          throw new NonRetryableError(authorized.reason);
        }
      } catch (error) {
        const reason = error instanceof NonRetryableError
          ? error.message
          : "Large report confirmation was not received; the report was cancelled.";
        await step.do("cancel-unconfirmed-report", DB_STEP_CONFIG, async () => {
          await refuseReport(context, reportId, reason);
          return { status: "cancelled" };
        });
        return { reportId, status: "cancelled", reason };
      }
    }

    // Steps 2..N: one deterministically named step per page. Keyset cursors come
    // from the previous step's saved result, so a replay follows the same path.
    const pages: ReportPageResult[] = [];
    let cursor: OrderCursor | null = null;
    for (let pageNumber = 1; pageNumber <= MAX_REPORT_PAGES; pageNumber++) {
      const page = await step.do(`read-orders-page-${pageNumber}`, DB_STEP_CONFIG, async () =>
        await readOrdersPage(
          context, reportId, context.periodStart, context.periodEndExclusive, cursor, pageNumber,
        ));
      pages.push(page);
      if (!page.hasMore) break;
      if (!page.lastOrderDate || !page.lastOrderId) {
        throw new NonRetryableError("A report page reported more orders without a cursor.");
      }
      cursor = { orderDate: page.lastOrderDate, orderId: page.lastOrderId };
    }

    // A short durable pause: no CPU while sleeping, and late-arriving imports settle first.
    await step.sleep("settle-imports", "10 seconds");

    // Final step: reduce the saved page aggregates and upsert the report owned by the user.
    const summary = await step.do("compute-and-save-report", DB_STEP_CONFIG, async () => {
      const computed = buildReportSummary(pages, context.periodStart, context.periodEnd);
      await saveReportSummary(context, reportId, computed);
      return computed;
    });

    // Wait for an admin's approval. The instance hibernates here: no CPU is used
    // and no Worker execution time is spent while it waits for up to 24 hours.
    let approval: SalesReportApprovalEvent;
    try {
      const received = await step.waitForEvent<SalesReportApprovalEvent>("await-approval", {
        type: SALES_REPORT_APPROVAL_EVENT,
        timeout: SALES_REPORT_APPROVAL_TIMEOUT,
      });
      approval = approvalEventSchema.parse(received.payload);
    } catch {
      await step.do("expire-report", DB_STEP_CONFIG, async () => {
        await expireReport(context, reportId, "Approval was not received within 24 hours; the report was not published.");
        return { status: "expired" };
      });
      return { reportId, status: "expired" };
    }

    const published = await step.do("verify-authority-and-publish", DB_STEP_CONFIG, async () => {
      // Authority is re-checked in D1 right before publishing, never trusted from the event.
      const authorization = await checkApprovalAuthority(
        this.env, context.orgId, approval.approverUserId, context.startedByUserId,
      );
      if (!authorization.ok) {
        if (authorization.actor) await refuseReport(authorization.actor, reportId, authorization.reason);
        throw new NonRetryableError(authorization.reason);
      }
      await forTenant(authorization.actor, (client) =>
        tenantQuery(client, authorization.actor.orgId, publishReportSql, [
          authorization.actor.orgId, reportId, approval.approverUserId,
        ]));
      return { status: "published" as const };
    });

    return { reportId, status: published.status, totals: summary.totals };
  }
}
