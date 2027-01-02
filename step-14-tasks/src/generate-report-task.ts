import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import { checkWriteRateLimit } from "./rate-limit.ts";
import { insertQueuedReportSql, markReportFailedSql } from "./report-tools.ts";
import { MAX_CONFIRMED_MONTHS, type SalesReportParams } from "./sales-report.ts";
import { tenantEnvelope, type TenantContext } from "./tenant.ts";
import { contextSupportsTasks, createTaskResult, type RequestExtra } from "./tasks.ts";

const generateSalesReportInput = z.object({
  months: z.number().int().min(1).max(MAX_CONFIRMED_MONTHS).optional()
    .describe("Number of months of orders to cover (default 12; above 12 requires confirmation)."),
}).strict();

type ReportWorkflowBinding = Pick<Workflow<SalesReportParams>, "create">;
type OrderCounter = (actor: TenantContext, months: number) => Promise<number>;
const saveConfirmationMetaSql = `UPDATE reports SET confirmation_meta = $3::jsonb, updated_at = now()
  WHERE org_id = $1 AND report_id = $2`;

/**
 * Task-based entry point for the step 13 Workflow. A >12-month report saves its
 * size in the tenant-scoped reports row and pauses the Workflow at
 * await-initial-confirm; tasks/get then surfaces input_required with an
 * elicitation form. Clients without Tasks support use the step 13 tools.
 */
export function registerGenerateSalesReportTask(
  server: McpServer,
  getActor: (extra: RequestExtra) => TenantContext,
  workflow: ReportWorkflowBinding,
  countOrders: OrderCounter,
): void {
  server.registerTool(
    "generate_sales_report",
    {
      description:
        "Generate a durable sales report over this company's orders and return a task handle right away. Reports over 12 months ask for confirmation before reading the orders. Poll with tasks/get for progress, answer a confirmation with tasks/update, or cancel with tasks/cancel. Clients without Tasks support should use start_sales_report and get_report_status instead.",
      // No outputSchema: a task-based call returns CreateTaskResult, not a CallToolResult.
      inputSchema: generateSalesReportInput,
      annotations: {
        title: "Generate Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (_input, extra) => {
      const actor = getActor(extra as RequestExtra);
      if (!contextSupportsTasks(extra)) {
        return {
          isError: true,
          content: [{ type: "text", text: "This server's generate_sales_report tool requires Tasks support. Use start_sales_report and get_report_status instead." }],
          _meta: { cacheScope: "private" as const },
        };
      }

      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;

      const { months = 12 } = _input;
      const needsConfirmation = months > 12;
      const orderCount = needsConfirmation ? await countOrders(actor, months) : 0;
      const reportId = crypto.randomUUID();
      await forTenant(actor, (client) =>
        tenantQuery(client, actor.orgId, insertQueuedReportSql, [actor.orgId, reportId, actor.userId]));
      try {
        const instance = await workflow.create({
          id: reportId,
          params: { reportId, ...(needsConfirmation ? { months } : {}), envelope: tenantEnvelope(actor) },
        });
        if (needsConfirmation) {
          // Durable, tenant-scoped size for tasks/get to mint the sealed form.
          await forTenant(actor, (client) =>
            tenantQuery(client, actor.orgId, saveConfirmationMetaSql, [
              actor.orgId, reportId, JSON.stringify({ months, orderCount }),
            ]));
        }
        // The Workflow instance exists before the handle is sent, so an
        // immediate tasks/get from any Worker replica can read its status.
        // The Tasks extension returns CreateTaskResult here instead of a
        // CallToolResult; the 2026-07-28 wire allows resultType "task" on
        // tools/call, so the SDK forwards it verbatim.
        return createTaskResult(instance.id) as unknown as CallToolResult;
      } catch (error) {
        console.error("step14_report_task_start_failed", { reportId, orgId: actor.orgId, requestId: actor.requestId, error });
        await forTenant(actor, (client) =>
          tenantQuery(client, actor.orgId, markReportFailedSql, [
            actor.orgId, "The report could not be started; try again.", reportId,
          ]));
        return {
          isError: true,
          content: [{ type: "text", text: "The report could not be started right now. Try again." }],
          _meta: { cacheScope: "private" as const },
        };
      }
    },
  );
}
