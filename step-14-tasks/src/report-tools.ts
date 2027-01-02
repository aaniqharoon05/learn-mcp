import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import { checkWriteRateLimit } from "./rate-limit.ts";
import {
  getReportRowSql,
  SALES_REPORT_APPROVAL_EVENT,
  summarySchema,
  type SalesReportParams,
} from "./sales-report.ts";
import { adminDenial, tenantEnvelope, type TenantContext } from "./tenant.ts";
import { cancelOwnedWorkflow } from "./tasks.ts";

const startSalesReportInput = z.object({}).strict();
const startSalesReportOutput = z.object({
  runId: z.string().uuid(),
  status: z.literal("queued"),
  message: z.string(),
});
const getReportStatusInput = z.object({
  runId: z.string().uuid().describe("The run ID returned by start_sales_report."),
}).strict();
const workflowStatusSchema = z.enum([
  "queued", "running", "paused", "errored", "terminated", "complete", "waiting", "waitingForPause", "rollingBack", "unknown",
]);
const reportStatusSchema = z.enum(["queued", "running", "awaiting_approval", "published", "expired", "refused", "failed"]);
const approveReportOutput = z.object({
  runId: z.string().uuid(),
  status: z.literal("approval_sent"),
  message: z.string(),
});
const cancelReportOutput = z.object({
  runId: z.string().uuid(),
  status: z.literal("cancelled"),
  message: z.string(),
});
const getReportStatusOutput = z.object({
  runId: z.string().uuid(),
  status: workflowStatusSchema,
  reportStatus: reportStatusSchema,
  currentStep: z.string(),
  finished: z.boolean(),
  error: z.string().optional(),
  summary: summarySchema.optional(),
  message: z.string(),
});

export const insertQueuedReportSql = `INSERT INTO reports (org_id, report_id, started_by_user_id, status, current_step)
  VALUES ($1, $2, $3, 'queued', 'queued')
  ON CONFLICT (org_id, report_id) DO NOTHING`;
export const markReportFailedSql = `UPDATE reports SET status = 'failed', reason = $2, updated_at = now()
  WHERE org_id = $1 AND report_id = $3`;

type ReportWorkflowBinding = Pick<Workflow<SalesReportParams>, "create" | "get">;

export function registerReportTools(
  server: McpServer,
  getActor: (extra: { http?: { authInfo?: AuthInfo } }) => TenantContext,
  workflow: ReportWorkflowBinding,
  authDb: D1Database,
): void {
  server.registerTool(
    "start_sales_report",
    {
      description:
        "Start a durable sales report over the last 12 months of this company's orders and return its run ID right away. The report reads orders in pages, computes totals by month, product and customer, and saves a summary for a manager's approval. Use get_report_status with the run ID to check progress.",
      inputSchema: startSalesReportInput,
      outputSchema: startSalesReportOutput,
      annotations: { title: "Start Sales Report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (_input, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;

      const reportId = crypto.randomUUID();
      await forTenant(actor, (client) =>
        tenantQuery(client, actor.orgId, insertQueuedReportSql, [actor.orgId, reportId, actor.userId]));
      try {
        const instance = await workflow.create({
          id: reportId,
          params: { reportId, envelope: tenantEnvelope(actor) },
        });
        const output = startSalesReportOutput.parse({
          runId: instance.id,
          status: "queued",
          message: `Sales report ${instance.id} queued. Use get_report_status to check progress.`,
        });
        return { content: [{ type: "text", text: output.message }], structuredContent: output };
      } catch (error) {
        console.error("step14_report_start_failed", { reportId, orgId: actor.orgId, requestId: actor.requestId, error });
        await forTenant(actor, (client) =>
          tenantQuery(client, actor.orgId, markReportFailedSql, [
            actor.orgId, "The report could not be started; try again.", reportId,
          ]));
        return {
          isError: true,
          content: [{ type: "text", text: "The report could not be started right now. Try again." }],
          _meta: { cacheScope: "private" },
        };
      }
    },
  );

  server.registerTool(
    "get_report_status",
    {
      description:
        "Check one sales report run in your company by its run ID: current step, any error, and the short report summary once it is ready. Use after start_sales_report.",
      inputSchema: getReportStatusInput,
      outputSchema: getReportStatusOutput,
      annotations: { title: "Get Sales Report Status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId }, extra) => {
      const actor = getActor(extra);
      // The reports row is tenant-scoped by RLS and org_id = $1: another company's run has no row here.
      const record = await forTenant(actor, (client) =>
        tenantQuery(client, actor.orgId, getReportRowSql, [actor.orgId, runId]));
      const row = record.rows[0];
      if (!row) {
        return {
          isError: true,
          content: [{ type: "text", text: "No sales report with that run ID was found for your company." }],
          _meta: { cacheScope: "private" },
        };
      }
      if (String(row.started_by_user_id) !== actor.userId && actor.role !== "admin") {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: this report belongs to another user in your company." }],
          _meta: { cacheScope: "private" },
        };
      }

      const reportStatus = reportStatusSchema.parse(row.status);
      const currentStep = String(row.current_step);
      let status: z.infer<typeof workflowStatusSchema> = "queued";
      let error: string | undefined;
      try {
        const instance = await workflow.get(runId);
        const details = await instance.status();
        status = details.status;
        if (details.error?.message) {
          error = `${details.error.name}: ${details.error.message}`.slice(0, 300);
        }
      } catch {
        // Instance state may have aged out of retention; the reports row is still authoritative.
        status = reportStatus === "published" ? "complete" : "unknown";
      }

      const finished = status === "complete" || status === "errored" || status === "terminated" ||
        ["published", "expired", "refused", "failed"].includes(reportStatus);
      const reason = row.reason ? String(row.reason).slice(0, 300) : undefined;
      const effectiveError = error ?? reason;
      const parsedSummary = finished && row.summary ? summarySchema.safeParse(row.summary) : null;
      const summary = parsedSummary?.success ? parsedSummary.data : undefined;

      const headline = summary
        ? `Report ${runId} is ready: ${summary.totals.orderCount} order(s), total revenue ${summary.totals.revenue}.`
        : `Report ${runId} is ${status} (step: ${currentStep}).`;
      const output = getReportStatusOutput.parse({
        runId, status, reportStatus, currentStep, finished,
        ...(effectiveError ? { error: effectiveError } : {}),
        ...(summary ? { summary } : {}),
        message: `${headline}${effectiveError ? ` ${effectiveError}` : ""}`,
      });
      return {
        content: [{ type: "text", text: output.message }],
        structuredContent: output,
        _meta: { cacheScope: "private" },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      description:
        "Approve one sales report run in your company so its final publish step can run. Company admins only. Re-checks your live admin role before sending the approval event; use get_report_status afterwards to confirm publication.",
      inputSchema: getReportStatusInput,
      outputSchema: approveReportOutput,
      annotations: { title: "Approve Sales Report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ runId }, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      const denial = adminDenial(actor.role);
      if (denial) return { isError: true, content: [{ type: "text", text: denial }], _meta: { cacheScope: "private" } };

      // The token's role is a snapshot; re-check live membership before sending approval.
      const member = await authDb.prepare(
        "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
      ).bind(actor.userId, actor.orgId).first<{ role: string }>();
      if (member?.role !== "admin") {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: your admin role was removed; this report was not approved." }],
          _meta: { cacheScope: "private" },
        };
      }

      const record = await forTenant(actor, (client) =>
        tenantQuery(client, actor.orgId, getReportRowSql, [actor.orgId, runId]));
      const row = record.rows[0];
      if (!row) {
        return {
          isError: true,
          content: [{ type: "text", text: "No sales report with that run ID was found for your company." }],
          _meta: { cacheScope: "private" },
        };
      }
      if (String(row.status) !== "awaiting_approval") {
        return {
          isError: true,
          content: [{ type: "text", text: `Report ${runId} is not waiting for approval (status: ${String(row.status)}).` }],
          _meta: { cacheScope: "private" },
        };
      }

      try {
        const instance = await workflow.get(runId);
        await instance.sendEvent({
          type: SALES_REPORT_APPROVAL_EVENT,
          payload: { approverUserId: actor.userId, requestId: actor.requestId },
        });
      } catch (error) {
        console.error("step14_report_approval_failed", { runId, orgId: actor.orgId, requestId: actor.requestId, error });
        return {
          isError: true,
          content: [{ type: "text", text: "The approval could not be delivered right now. Check get_report_status before trying again." }],
          _meta: { cacheScope: "private" },
        };
      }
      const output = approveReportOutput.parse({
        runId,
        status: "approval_sent",
        message: `Approval sent for report ${runId}. Use get_report_status to confirm it was published.`,
      });
      return {
        content: [{ type: "text", text: output.message }],
        structuredContent: output,
        _meta: { cacheScope: "private" },
      };
    },
  );

  server.registerTool(
    "cancel_sales_report",
    {
      description:
        "Cancel one sales report run in your company by its run ID. Terminates the underlying Workflow instance so no further steps or publication happen, and does not touch another company's run. Use get_report_status afterwards to confirm the terminated status.",
      inputSchema: getReportStatusInput,
      outputSchema: cancelReportOutput,
      annotations: { title: "Cancel Sales Report", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ runId }, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      try {
        // Same ownership check and termination as tasks/cancel, for clients
        // that do not support the Tasks extension yet.
        await cancelOwnedWorkflow(actor, runId, workflow);
      } catch {
        return {
          isError: true,
          content: [{ type: "text", text: "No sales report with that run ID was found for your company." }],
          _meta: { cacheScope: "private" },
        };
      }
      const output = cancelReportOutput.parse({
        runId,
        status: "cancelled",
        message: `Report ${runId} was cancelled. Use get_report_status to confirm it is terminated.`,
      });
      return {
        content: [{ type: "text", text: output.message }],
        structuredContent: output,
        _meta: { cacheScope: "private" },
      };
    },
  );
}
