import {
  createRequestStateCodec,
  inputRequired,
  ProtocolError,
  ProtocolErrorCode,
  type AuthInfo,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import {
  confirmationEventSchema,
  countOrdersInWindowSql,
  MAX_CONFIRMED_MONTHS,
  reportWindow,
  SALES_REPORT_CONFIRM_EVENT,
} from "./sales-report.ts";
import type { TenantContext } from "./tenant.ts";
import type { RequestExtra } from "./tasks.ts";

export const CONFIRMATION_INPUT_KEY = "confirm_large_report";
export const CONFIRMATION_TIMEOUT_SECONDS = 24 * 60 * 60;

// Elicitation's requestedSchema does not allow additionalProperties, so do not use .strict() here.
export const confirmationResponseSchema = z.object({
  confirm: z.boolean(),
});

export const confirmationStateSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  reportId: z.string().uuid(),
  months: z.number().int().min(13).max(MAX_CONFIRMED_MONTHS),
  orderCount: z.number().int().min(0),
}).strict();
export type ConfirmationState = z.infer<typeof confirmationStateSchema>;

export type ConfirmationEvent = z.infer<typeof confirmationEventSchema>;

export const confirmationCancelEventSchema = z.object({
  reason: z.string().min(1).max(300),
}).strict();
export type ConfirmationCancelEvent = z.infer<typeof confirmationCancelEventSchema>;

const updateTaskParamsSchema = z.object({
  taskId: z.string().uuid(),
  inputResponses: z.record(z.string(), z.unknown()),
  _meta: z.record(z.string(), z.unknown()).optional(),
}).strict();

/**
 * The HMAC key is a stable server secret shared by every Worker replica so a
 * sealed confirmation minted by one copy verifies on another. Binding to the
 * signed-in org+user stops a client from replaying another company's or user's
 * sealed state.
 */
export function createConfirmationCodec(secret: string) {
  return createRequestStateCodec<ConfirmationState>({
    key: secret,
    ttlSeconds: CONFIRMATION_TIMEOUT_SECONDS,
    bind: (ctx: ServerContext) => {
      const tenant = ctx.http?.authInfo?.extra?.tenant as TenantContext | undefined;
      return `${tenant?.orgId ?? ""}\0${tenant?.userId ?? ""}`;
    },
  });
}

type Codec = ReturnType<typeof createConfirmationCodec>;

/** Counts how many orders the requested (>12 month) window would read. */
export async function countReportOrders(
  actor: TenantContext,
  months: number,
): Promise<number> {
  const { periodStart, periodEndExclusive } = reportWindow(months);
  const record = await forTenant(actor, (client) =>
    tenantQuery(client, actor.orgId, countOrdersInWindowSql, [
      actor.orgId, periodStart, periodEndExclusive,
    ]));
  const count = Number(record.rows[0]?.orderCount ?? 0);
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
}

/** Builds the sealed inputRequests/requestState pair for a large-report confirmation. */
export async function buildConfirmationInput(
  codec: Codec,
  ctx: ServerContext,
  actor: TenantContext,
  reportId: string,
  months: number,
  orderCount: number,
) {
  const requestState = await codec.mint({
    orgId: actor.orgId,
    userId: actor.userId,
    reportId,
    months,
    orderCount,
  }, ctx);
  return {
    requestState,
    inputRequests: {
      [CONFIRMATION_INPUT_KEY]: inputRequired.elicit({
        message: `This ${months}-month sales report covers ${orderCount.toLocaleString()} orders. Generate it?`,
        requestedSchema: confirmationResponseSchema,
      }),
    },
  };
}

type WorkflowWithEvents = {
  get: (id: string) => Promise<{
    sendEvent: (event: { type: string; payload: unknown }) => Promise<void>;
    terminate?: () => Promise<void>;
  }>;
};

/**
 * Serves tasks/update for a pending confirmation. The SDK has already verified
 * the HMAC-sealed requestState (including its org+user bind) before entering
 * this handler. We additionally check the task ID, company, user and live D1
 * membership before delivering the event to the waiting Workflow run.
 */
export function registerTaskUpdateHandler(
  server: {
    server: {
      setRequestHandler: (
        method: string,
        schemas: { params: z.ZodType },
        handler: (params: unknown, ctx: ServerContext) => Promise<unknown>,
      ) => void;
    };
  },
  codec: Codec,
  getActor: (extra: RequestExtra) => TenantContext,
  workflow: WorkflowWithEvents,
  authDb: D1Database,
): void {
  server.server.setRequestHandler("tasks/update", { params: updateTaskParamsSchema }, async (params, ctx) => {
    const actor = getActor(ctx);
    const { taskId, inputResponses } = params as {
      taskId: string;
      inputResponses: Record<string, unknown>;
    };

    // Fail closed on a missing, tampered, expired or differently-bound state.
    let state: ConfirmationState;
    try {
      state = confirmationStateSchema.parse(ctx.mcpReq.requestState<ConfirmationState>());
    } catch {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid or expired confirmation state.");
    }
    if (state.reportId !== taskId || state.orgId !== actor.orgId || state.userId !== actor.userId) {
      console.warn("step14_task_update_denied", { taskId, orgId: actor.orgId, requestId: actor.requestId });
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "No pending confirmation was found for your company.");
    }

    // The token is a snapshot: re-check live membership right before acting.
    const member = await authDb.prepare(
      "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
    ).bind(actor.userId, actor.orgId).first<{ role: string }>();
    if (!member || (member.role !== "member" && member.role !== "admin")) {
      const reason = "The user who started this report is no longer a member of the company.";
      try {
        const instance = await workflow.get(taskId);
        await instance.sendEvent({ type: "report-cancel", payload: { reason } });
      } catch (error) {
        console.error("step14_task_update_cancel_failed", { taskId, orgId: actor.orgId, error });
      }
      return {
        resultType: "complete" as const,
        status: "cancelled",
        statusMessage: reason,
      };
    }

    const response = inputResponses[CONFIRMATION_INPUT_KEY];
    const accepted = response && typeof response === "object" && "result" in response
      ? (response as { result?: unknown }).result
      : response;
    const parsed = confirmationResponseSchema.safeParse(accepted);
    if (!parsed.success || !parsed.data.confirm) {
      const reason = "Large report confirmation was declined by the user.";
      try {
        const instance = await workflow.get(taskId);
        await instance.sendEvent({ type: "report-cancel", payload: { reason } });
      } catch (error) {
        console.error("step14_task_update_decline_failed", { taskId, orgId: actor.orgId, error });
      }
      return { resultType: "complete" as const, status: "cancelled", statusMessage: reason };
    }

    const event: ConfirmationEvent = {
      approvedByUserId: actor.userId,
      requestId: actor.requestId,
      months: state.months,
    };
    try {
      const instance = await workflow.get(taskId);
      await instance.sendEvent({ type: SALES_REPORT_CONFIRM_EVENT, payload: event });
    } catch (error) {
      console.error("step14_task_update_failed", { taskId, orgId: actor.orgId, requestId: actor.requestId, error });
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The confirmation could not be delivered right now.");
    }
    // A tasks/update acknowledgement is an empty result; the client follows
    // with tasks/get to see the task start working.
    return { resultType: "complete" as const };
  });
}
