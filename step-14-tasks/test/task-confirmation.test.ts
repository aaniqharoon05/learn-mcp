import { McpServer, CLIENT_CAPABILITIES_META_KEY, ProtocolError, type AuthInfo } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerGenerateSalesReportTask } from "../src/generate-report-task.ts";
import {
  buildConfirmationInput,
  confirmationCancelEventSchema,
  CONFIRMATION_INPUT_KEY,
  createConfirmationCodec,
  registerTaskUpdateHandler,
} from "../src/task-confirmation.ts";
import {
  confirmationEventSchema,
  countOrdersInWindowSql,
  reportWindow,
  SALES_REPORT_CONFIRM_EVENT,
} from "../src/sales-report.ts";
import { registerTaskHandlers, TASKS_EXTENSION_ID } from "../src/tasks.ts";
import type { TenantContext } from "../src/tenant.ts";

const HMAC_KEY = "0123456789abcdef0123456789abcdef";

type ReportRow = {
  orgId: string;
  reportId: string;
  startedBy: string;
  status: string;
  currentStep: string;
  summary: unknown;
  reason: string | null;
  confirmationMeta: unknown;
  createdAt: string;
  updatedAt: string;
};

const fake = vi.hoisted(() => {
  const state = {
    reports: [] as ReportRow[],
    created: [] as Array<{ id?: string; params?: unknown }>,
    sentEvents: [] as Array<{ id: string; type: string; payload: unknown }>,
    terminated: [] as string[],
    instanceStatus: { status: "waiting" } as { status: string; error?: { name: string; message: string } },
    orderCount: 4217,
    roles: { "company-a:user-1": "admin", "company-b:user-2": "admin" } as Record<string, string>,
  };
  return {
    state,
    async forTenant(actor: { orgId: string }, work: (client: unknown) => Promise<unknown>) {
      const client = {
        query: (sql: string, values: unknown[]) => {
          const [orgId, reportId] = values as [string, string, ...unknown[]];
          if (orgId !== actor.orgId) throw new Error("RLS would block this tenant.");
          if (sql.includes("INSERT INTO reports")) {
            const [, id, startedBy] = values as [string, string, string];
            if (!state.reports.some((row) => row.orgId === orgId && row.reportId === id)) {
              state.reports.push({
                orgId, reportId: id, startedBy, status: "queued", currentStep: "queued",
                summary: null, reason: null, confirmationMeta: null,
                createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
              });
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes(countOrdersInWindowSql)) return { rows: [{ orderCount: state.orderCount }], rowCount: 1 };
          if (sql.includes("UPDATE reports SET confirmation_meta")) {
            const meta = values[2];
            const found = state.reports.find((row) => row.orgId === orgId && row.reportId === reportId);
            if (found) found.confirmationMeta = typeof meta === "string" ? JSON.parse(meta) : meta;
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("FROM reports")) {
            const found = state.reports.find((row) => row.orgId === orgId && row.reportId === reportId);
            if (!found) return { rows: [], rowCount: 0 };
            return {
              rows: [{
                status: found.status,
                current_step: found.currentStep,
                started_by_user_id: found.startedBy,
                summary: found.summary,
                reason: found.reason,
                confirmation_meta: found.confirmationMeta,
                created_at: found.createdAt,
                updated_at: found.updatedAt,
              }],
              rowCount: 1,
            };
          }
          throw new Error(`Unexpected SQL in fake client: ${sql}`);
        },
      };
      return work(client);
    },
    tenantQuery(client: { query: (sql: string, values: unknown[]) => Promise<unknown> }, _orgId: string, sql: string, values: unknown[]) {
      return client.query(sql, values);
    },
  };
});

vi.mock("../src/database.ts", () => ({ forTenant: fake.forTenant, tenantQuery: fake.tenantQuery }));
vi.mock("../src/rate-limit.ts", () => ({ checkWriteRateLimit: async () => null }));

const companyA: TenantContext = {
  userId: "user-1", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const companyB: TenantContext = {
  userId: "user-2", orgId: "company-b", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-b",
};

const workflow = {
  async create(options: { id?: string; params?: unknown }) {
    fake.state.created.push(options);
    return { id: options.id ?? "019b0000-0000-4000-8000-000000000001" };
  },
  async get(id: string) {
    return {
      id,
      status: async () => fake.state.instanceStatus,
      sendEvent: async (event: { type: string; payload: unknown }) => {
        fake.state.sentEvents.push({ id, ...event });
      },
      terminate: async () => { fake.state.terminated.push(id); },
    };
  },
};

const authDb = {
  prepare: () => ({
    bind: (...values: unknown[]) => ({
      first: async () => {
        const [userId, orgId] = values as [string, string];
        const role = fake.state.roles[`${orgId}:${userId}`];
        return role ? { role } : null;
      },
    }),
  }),
} as unknown as D1Database;

function authInfoFor(actor: TenantContext): AuthInfo {
  return {
    token: "test-token", clientId: "test-client", scopes: ["mcp"],
    resource: new URL("http://localhost/mcp"),
    extra: { tenant: actor as unknown as Record<string, unknown> },
  };
}

function getActor(extra: { http?: { authInfo?: AuthInfo } }): TenantContext {
  const actor = extra.http?.authInfo?.extra?.tenant as TenantContext | undefined;
  if (!actor) throw new Error("missing tenant");
  return actor;
}

const codec = createConfirmationCodec(HMAC_KEY);

function buildServer() {
  const server = new McpServer({ name: "confirmation-test", version: "1.0.0" });
  registerTaskHandlers(server, getActor, workflow as never, async (ctx, actor, taskId, meta) =>
    buildConfirmationInput(codec, ctx as never, actor, taskId, meta.months, meta.orderCount));
  registerTaskUpdateHandler(server, codec, getActor, workflow as never, authDb);
  registerGenerateSalesReportTask(server, getActor, workflow as never, async () => fake.state.orderCount);
  return server;
}

function modernCtx(actor: TenantContext) {
  return {
    http: { authInfo: authInfoFor(actor) },
    mcpReq: {
      envelope: {
        [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [TASKS_EXTENSION_ID]: {} } },
      },
    },
  };
}

/** Invoke a handler registered with server.server.setRequestHandler, as dispatch would. */
async function callRaw(server: McpServer, method: string, params: Record<string, unknown>, ctx: Record<string, unknown>) {
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, (req: unknown, ctx: unknown) => Promise<unknown>> })._requestHandlers;
  const handler = handlers.get(method);
  if (!handler) throw new Error(`no handler for ${method}`);
  return handler({ params }, ctx);
}

async function callGenerateTool(server: McpServer, args: Record<string, unknown>, actor: TenantContext) {
  const tools = (server as unknown as {
    _registeredTools: Record<string, { executor: (args: unknown, ctx: unknown) => Promise<unknown> }>;
  })._registeredTools;
  return tools.generate_sales_report.executor(args, modernCtx(actor));
}

/** Reproduces the SDK's requestState.verify seam before entering tasks/update. */
async function callUpdate(
  server: McpServer,
  taskId: string,
  responses: Record<string, unknown>,
  actor: TenantContext,
  state?: string,
) {
  const ctx = modernCtx(actor);
  if (state !== undefined) {
    // Mirror the SDK's requestState.verify seam: verify/throw, then expose the decoded payload.
    const decoded = await codec.verify(state, ctx as never);
    (ctx.mcpReq as Record<string, unknown>).requestState = () => decoded;
  } else {
    (ctx.mcpReq as Record<string, unknown>).requestState = () => undefined;
  }
  return callRaw(server, "tasks/update", { taskId, inputResponses: responses }, ctx);
}

beforeEach(() => {
  fake.state.reports.length = 0;
  fake.state.created.length = 0;
  fake.state.sentEvents.length = 0;
  fake.state.terminated.length = 0;
  fake.state.instanceStatus = { status: "waiting" };
  fake.state.orderCount = 4217;
  fake.state.roles = { "company-a:user-1": "admin", "company-b:user-2": "admin" };
});

describe("large-report confirmation gate", () => {
  it("saves the real order count and starts the Workflow waiting for confirmation", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as {
      resultType: string; taskId: string; status: string;
    };
    expect(handle.resultType).toBe("task");
    expect(handle.status).toBe("working");
    expect(fake.state.created).toEqual([{
      id: handle.taskId,
      params: {
        reportId: handle.taskId,
        months: 18,
        envelope: { orgId: "company-a", userId: "user-1", requestId: "request-a" },
      },
    }]);
    const row = fake.state.reports[0];
    expect(row.confirmationMeta).toEqual({ months: 18, orderCount: 4217 });
    expect(row.currentStep).toBe("queued");
  });

  it("does not count orders or ask for confirmation for the default 12-month report", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, {}, companyA) as { taskId: string };
    expect(fake.state.reports[0].confirmationMeta).toBeNull();
    expect((fake.state.created[0].params as { months?: number }).months).toBeUndefined();
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as {
      status: string; statusMessage: string;
    };
    expect(get.status).toBe("working");
    expect(get.statusMessage).toBe("queued");
  });

  it("surfaces input_required with a sealed elicitation form stating the size", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    const row = fake.state.reports[0];
    row.currentStep = "await-large-report-confirm";
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as {
      status: string; requestState: string; inputRequests: Record<string, { params?: { message?: string } }>;
    };
    expect(get.status).toBe("input_required");
    expect(get.requestState).toMatch(/^v1\./);
    expect(get.inputRequests[CONFIRMATION_INPUT_KEY].params?.message).toContain("18-month");
    expect(get.inputRequests[CONFIRMATION_INPUT_KEY].params?.message).toContain("4,217");
  });

  it("continues the Workflow on confirmed answer with verified sealed state", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    const row = fake.state.reports[0];
    row.currentStep = "await-large-report-confirm";
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as { requestState: string };
    const ack = await callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      companyA, get.requestState,
    ) as { resultType: string };
    expect(ack.resultType).toBe("complete");
    expect(fake.state.sentEvents).toHaveLength(1);
    expect(fake.state.sentEvents[0].type).toBe(SALES_REPORT_CONFIRM_EVENT);
    expect(confirmationEventSchema.safeParse(fake.state.sentEvents[0].payload).success).toBe(true);
  });

  it("cancels the run when the confirmation is declined", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    const row = fake.state.reports[0];
    row.currentStep = "await-large-report-confirm";
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as { requestState: string };
    await callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: false } } },
      companyA, get.requestState,
    );
    expect(fake.state.sentEvents).toHaveLength(1);
    expect(confirmationCancelEventSchema.safeParse(fake.state.sentEvents[0].payload).success).toBe(true);
  });

  it("refuses a tampered or missing sealed state", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    await expect(callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      companyA, "v1.forged.state",
    )).rejects.toThrow();
    await expect(callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      companyA,
    )).rejects.toBeInstanceOf(ProtocolError);
    expect(fake.state.sentEvents).toEqual([]);
  });

  it("refuses a sealed state replayed by a different user or company", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    fake.state.reports[0].currentStep = "await-large-report-confirm";
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as { requestState: string };
    await expect(callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      companyB, get.requestState,
    )).rejects.toThrow();
    await expect(callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      { ...companyA, userId: "user-9", role: "member" }, get.requestState,
    )).rejects.toThrow();
    expect(fake.state.sentEvents).toEqual([]);
  });

  it("cancels with a clear reason when the user was removed while waiting", async () => {
    const server = buildServer();
    const handle = await callGenerateTool(server, { months: 18 }, companyA) as { taskId: string };
    fake.state.reports[0].currentStep = "await-large-report-confirm";
    const get = await callRaw(server, "tasks/get", { taskId: handle.taskId }, modernCtx(companyA)) as { requestState: string };
    // Remove the starter's membership after the task entered input_required.
    delete fake.state.roles["company-a:user-1"];
    const ack = await callUpdate(
      server, handle.taskId,
      { [CONFIRMATION_INPUT_KEY]: { result: { confirm: true } } },
      companyA, get.requestState,
    ) as { status: string; statusMessage: string };
    expect(ack.status).toBe("cancelled");
    expect(ack.statusMessage).toContain("no longer a member");
    expect(fake.state.sentEvents).toHaveLength(1);
    expect(fake.state.sentEvents[0].type).toBe("report-cancel");
    expect((fake.state.sentEvents[0].payload as { reason: string }).reason).toContain("no longer a member");
  });

  it("computes the confirmation window from the same reportWindow used by the Workflow", () => {
    const window = reportWindow(18, new Date("2026-01-02T00:00:00.000Z"));
    expect(window).toEqual({
      periodStart: "2024-07-02",
      periodEnd: "2026-01-02",
      periodEndExclusive: "2026-01-03",
    });
  });
});
