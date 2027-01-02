import {
  CLIENT_CAPABILITIES_META_KEY,
  ProtocolError,
  ProtocolErrorCode,
  type AuthInfo,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import { summarySchema, type ReportSummary } from "./sales-report.ts";
import type { TenantContext } from "./tenant.ts";
import { TASK_STATUS_URI } from "./widgets.ts";

/** Same ownership columns as getReportRowSql, plus timestamps for the Task view. */
const getTaskRowSql = `SELECT status, current_step, started_by_user_id, summary, reason, confirmation_meta, created_at, updated_at
  FROM reports WHERE org_id = $1 AND report_id = $2`;

/** The MCP Tasks extension identifier advertised in server/discover capabilities. */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
export const TASK_POLL_INTERVAL_MS = 3000;
export const TASK_TTL_MS = 24 * 60 * 60 * 1000;

const taskIdParamsSchema = z.object({
  taskId: z.string().uuid(),
  _meta: z.record(z.string(), z.unknown()).optional(),
}).strict();

export type RequestExtra = { http?: { authInfo?: AuthInfo } };

/** Whether a ClientCapabilities object declares the Tasks extension. */
export function clientCapabilitiesHaveTasks(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) return false;
  const extensions = (capabilities as Record<string, unknown>).extensions;
  if (!extensions || typeof extensions !== "object" || Array.isArray(extensions)) return false;
  return TASKS_EXTENSION_ID in extensions;
}

/**
 * Client support for Tasks is declared per request in `_meta`, never inferred
 * from an earlier request. This reads the raw `_meta` object, whose
 * `io.modelcontextprotocol/clientCapabilities` key holds the capabilities.
 */
export function clientSupportsTasks(meta: unknown): boolean {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  return clientCapabilitiesHaveTasks((meta as Record<string, unknown>)[CLIENT_CAPABILITIES_META_KEY]);
}

type TaskCapabilityContext = {
  mcpReq?: {
    // 2026-07-28 lift moves the reserved envelope keys here and deletes them from _meta.
    envelope?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
  _meta?: Record<string, unknown>;
};

/**
 * Reads the per-request Tasks capability from a tool/request context on either
 * wire era: the lifted `mcpReq.envelope` (2026-07-28), the raw `mcpReq._meta`
 * (legacy or direct calls), or a top-level `_meta`.
 */
export function contextSupportsTasks(context: unknown): boolean {
  const ctx = context as TaskCapabilityContext | undefined;
  if (!ctx) return false;
  if (clientCapabilitiesHaveTasks(ctx.mcpReq?.envelope?.[CLIENT_CAPABILITIES_META_KEY])) return true;
  return clientSupportsTasks(ctx.mcpReq?._meta) || clientSupportsTasks(ctx._meta);
}

/** The flat CreateTaskResult shape from the Tasks extension 2026-07-28 schema. */
export function createTaskResult(taskId: string, startedAt: Date = new Date()) {
  return {
    resultType: "task" as const,
    taskId,
    status: "working" as const,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
    createdAt: startedAt.toISOString(),
    lastUpdatedAt: startedAt.toISOString(),
    _meta: { cacheScope: "private" as const, ui: { resourceUri: TASK_STATUS_URI } },
  };
}

export type WorkflowStatusView = {
  status: string;
  error?: { name?: string; message?: string };
};

export type ReportTaskRow = {
  status: string;
  current_step: string;
  started_by_user_id: string;
  summary: unknown;
  reason: string | null;
  confirmation_meta: unknown;
  created_at: string | Date;
  updated_at: string | Date;
};

function isoTime(value: string | Date | undefined, fallback: Date): string {
  if (value === undefined || value === null) return fallback.toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
}

type WorkflowInstance = {
  status: () => Promise<WorkflowStatusView>;
  terminate?: () => Promise<void>;
};

/** Shared ownership check + termination used by tasks/cancel and the fallback tool. */
export async function cancelOwnedWorkflow(
  actor: TenantContext,
  taskId: string,
  workflow: WorkflowBinding,
): Promise<void> {
  const row = await loadOwnedReport(actor, taskId);
  if (!row) {
    console.warn("step14_task_cancel_denied", { taskId, orgId: actor.orgId, requestId: actor.requestId });
    throw notFoundError();
  }
  try {
    const instance = await workflow.get(taskId);
    // Cancellation is cooperative in the spec, but terminating the Workflow
    // instance stops the durable steps and moves the task to a terminal state.
    if (instance.terminate) await instance.terminate();
  } catch (error) {
    console.error("step14_task_cancel_failed", { taskId, orgId: actor.orgId, requestId: actor.requestId, error });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The task could not be cancelled right now.");
  }
}
type WorkflowBinding = {
  get: (id: string) => Promise<WorkflowInstance>;
};

/** Map a Workflow instance's status plus the durable reports row onto the Tasks lifecycle. */
export function mapWorkflowToTaskStatus(workflowStatus: string, reportStatus: string) {
  if (workflowStatus === "terminated" || reportStatus === "refused") return "cancelled" as const;
  if (workflowStatus === "errored" || reportStatus === "failed" || reportStatus === "expired") return "failed" as const;
  if (workflowStatus === "complete") return "completed" as const;
  return "working" as const;
}

/** A completed task's `result` is the CallToolResult the original tool call would have returned. */
function completedToolResult(row: ReportTaskRow, taskId: string) {
  const parsed = row.summary ? summarySchema.safeParse(row.summary) : null;
  const summary: ReportSummary | undefined = parsed?.success ? parsed.data : undefined;
  const structuredContent = {
    taskId,
    reportStatus: row.status,
    ...(summary ? { summary } : {}),
    message: summary
      ? `Report ${taskId} is ready: ${summary.totals.orderCount} order(s), total revenue ${summary.totals.revenue}.`
      : `Report ${taskId} finished with status ${row.status}.`,
  };
  return {
    content: [{ type: "text" as const, text: structuredContent.message }],
    structuredContent,
  };
}

function failedTaskError(row: ReportTaskRow, workflowError?: { name?: string; message?: string }) {
  const message = workflowError?.message || row.reason || "The report failed.";
  return { code: ProtocolErrorCode.InternalError, message: message.slice(0, 300) };
}

/**
 * Every tasks/get and tasks/cancel call resolves ownership the same way:
 * an RLS-protected reports row for the caller's company, plus the caller's
 * own user or a company admin. A foreign task ID gets the same generic error
 * as an unknown one, so a guessed ID reveals nothing.
 */
async function loadOwnedReport(actor: TenantContext, taskId: string): Promise<ReportTaskRow | null> {
  const record = await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, getTaskRowSql, [actor.orgId, taskId]));
  const row = record.rows[0] as ReportTaskRow | undefined;
  if (!row) return null;
  if (String(row.started_by_user_id) !== actor.userId && actor.role !== "admin") return null;
  return row;
}

const notFoundError = () =>
  new ProtocolError(ProtocolErrorCode.InvalidParams, "No task with that ID was found for your company.");

function baseForTask(row: ReportTaskRow, taskId: string, status: "working" | "input_required" | "completed" | "failed" | "cancelled") {
  const now = new Date();
  return {
    taskId,
    status,
    createdAt: isoTime(row.created_at, now),
    lastUpdatedAt: isoTime(row.updated_at, now),
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
    _meta: { cacheScope: "private" as const, ui: { resourceUri: TASK_STATUS_URI } },
  };
}

export type ConfirmationBuilder = (
  ctx: unknown,
  actor: TenantContext,
  taskId: string,
  meta: { months: number; orderCount: number },
) => Promise<{ inputRequests: unknown; requestState: string } | null>;

export function registerTaskHandlers(
  server: {
    server: {
      setRequestHandler: (
        method: string,
        schemas: { params: z.ZodType },
        handler: (params: { taskId: string }, ctx: ServerContext) => Promise<unknown>,
      ) => void;
      registerCapabilities: (capabilities: Record<string, unknown>) => void;
    };
  },
  getActor: (extra: RequestExtra) => TenantContext,
  workflow: WorkflowBinding,
  buildConfirmation?: ConfirmationBuilder,
): void {
  // Advertise the Tasks extension on server/discover (2026-07-28 capabilities).
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });

  server.server.setRequestHandler("tasks/get", { params: taskIdParamsSchema }, async (params, ctx) => {
    const actor = getActor(ctx);
    const { taskId } = params;
    const row = await loadOwnedReport(actor, taskId);
    if (!row) {
      // Log the true reason for developers; the client gets no distinction between
      // a foreign company's task and one that never existed.
      console.warn("step14_task_get_denied", { taskId, orgId: actor.orgId, requestId: actor.requestId });
      throw notFoundError();
    }

    let details: WorkflowStatusView;
    try {
      const instance = await workflow.get(taskId);
      details = await instance.status();
    } catch {
      // Any stateless Worker replica can read the Workflow instance; if instance
      // retention has passed, the durable reports row is authoritative.
      details = { status: row.status === "published" ? "complete" : "errored" };
    }

    const status = mapWorkflowToTaskStatus(details.status, row.status);
    // When the Workflow is hibernating at the confirmation wait, tasks/get
    // surfaces input_required with the sealed elicitation form.
    if (status === "working" && row.current_step === "await-large-report-confirm" && buildConfirmation) {
      const meta = z.object({ months: z.number().int(), orderCount: z.number().int() }).safeParse(row.confirmation_meta);
      if (!meta.success) {
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The pending confirmation metadata is missing.");
      }
      const pending = await buildConfirmation(ctx, actor, taskId, meta.data);
      if (pending) {
        return {
          ...baseForTask(row, taskId, "input_required"),
          resultType: "complete" as const,
          status: "input_required" as const,
          statusMessage: "await-large-report-confirm",
          inputRequests: pending.inputRequests,
          requestState: pending.requestState,
        };
      }
    }
    const base = baseForTask(row, taskId, status);

    if (status === "completed") {
      return {
        ...base,
        resultType: "complete" as const,
        statusMessage: "complete",
        result: completedToolResult(row, taskId),
      };
    }
    if (status === "failed") {
      return {
        ...base,
        resultType: "complete" as const,
        statusMessage: row.reason ?? details.error?.message ?? "failed",
        error: failedTaskError(row, details.error),
      };
    }
    if (status === "cancelled") {
      return {
        ...base,
        resultType: "complete" as const,
        statusMessage: row.reason ? `cancelled: ${row.reason.slice(0, 200)}` : "cancelled",
      };
    }
    return {
      ...base,
      resultType: "complete" as const,
      statusMessage: row.current_step,
    };
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskIdParamsSchema }, async (params, ctx) => {
    const actor = getActor(ctx);
    await cancelOwnedWorkflow(actor, params.taskId, workflow);
    // The 2026-07-28 CancelTaskResult is an empty acknowledgement; the client
    // follows with tasks/get to observe the cancelled state.
    return { resultType: "complete" as const };
  });
}
