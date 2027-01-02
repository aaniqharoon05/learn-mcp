import { McpServer, CLIENT_CAPABILITIES_META_KEY, ProtocolError, type AuthInfo } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerGenerateSalesReportTask } from "../src/generate-report-task.ts";
import { createConfirmationCodec } from "../src/task-confirmation.ts";
import {
  clientSupportsTasks,
  contextSupportsTasks,
  mapWorkflowToTaskStatus,
  registerTaskHandlers,
  TASKS_EXTENSION_ID,
} from "../src/tasks.ts";
import type { TenantContext } from "../src/tenant.ts";

type ReportRow = {
  orgId: string;
  reportId: string;
  startedBy: string;
  status: string;
  currentStep: string;
  summary: unknown;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
};

const fake = vi.hoisted(() => {
  const state = {
    reports: [] as ReportRow[],
    created: [] as Array<{ id?: string; params?: unknown }>,
    instanceStatus: { status: "running" } as { status: string; error?: { name: string; message: string } },
    terminateCalls: [] as string[],
    throwOnCreate: false,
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
                summary: null, reason: null,
                createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
              });
            }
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
const runId = "019b0000-0000-4000-8000-000000000001";
const summary = {
  periodStart: "2025-01-12", periodEnd: "2026-01-12",
  totals: { orderCount: 2, units: 5, revenue: 200 },
  monthly: [{ month: "2026-01", orders: 2, revenue: 200 }],
  topProducts: [{ productName: "Tea", units: 5, revenue: 200 }],
  topCustomers: [{ customerName: "Shop A", orders: 2, revenue: 200 }],
  pageCount: 1,
};

const workflow = {
  async create(options: { id?: string; params?: unknown }) {
    if (fake.state.throwOnCreate) throw new Error("Workflows unavailable");
    fake.state.created.push(options);
    return { id: options.id ?? runId };
  },
  async get(id: string) {
    return {
      id,
      status: async () => fake.state.instanceStatus,
      terminate: async () => { fake.state.terminateCalls.push(id); },
    };
  },
};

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

function taskCapabilitiesMeta() {
  return {
    [CLIENT_CAPABILITIES_META_KEY]: {
      extensions: { [TASKS_EXTENSION_ID]: {} },
    },
  };
}

function buildServer() {
  const server = new McpServer({ name: "tasks-test", version: "1.0.0" });
  registerTaskHandlers(server, getActor, workflow as never);
  registerGenerateSalesReportTask(server, getActor, workflow as never, async () => 987);
  return server;
}

/** Invoke a handler registered with server.server.setRequestHandler, as dispatch would. */
async function callRaw(server: McpServer, method: string, params: Record<string, unknown>, actor: TenantContext) {
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, (req: unknown, ctx: unknown) => Promise<unknown>> })._requestHandlers;
  const handler = handlers.get(method);
  if (!handler) throw new Error(`no handler for ${method}`);
  return handler({ params }, { http: { authInfo: authInfoFor(actor) } });
}

async function callGenerateTool(server: McpServer, actor: TenantContext, meta?: unknown) {
  const tools = (server as unknown as {
    _registeredTools: Record<string, { executor: (args: unknown, ctx: unknown) => Promise<unknown> }>;
  })._registeredTools;
  const tool = tools.generate_sales_report;
  return tool.executor({}, {
    http: { authInfo: authInfoFor(actor) },
    mcpReq: { _meta: meta },
  });
}

beforeEach(() => {
  fake.state.reports.length = 0;
  fake.state.created.length = 0;
  fake.state.terminateCalls.length = 0;
  fake.state.instanceStatus = { status: "running" };
  fake.state.throwOnCreate = false;
  fake.state.reports.push({
    orgId: "company-a", reportId: runId, startedBy: "user-1",
    status: "running", currentStep: "read-orders-page-3", summary: null, reason: null,
    createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:05:00.000Z",
  });
});

describe("Tasks extension helpers", () => {
  it("detects Tasks support only from the per-request extension capability", () => {
    expect(clientSupportsTasks(undefined)).toBe(false);
    expect(clientSupportsTasks({})).toBe(false);
    expect(clientSupportsTasks({ [CLIENT_CAPABILITIES_META_KEY]: {} })).toBe(false);
    expect(clientSupportsTasks(taskCapabilitiesMeta())).toBe(true);
  });

  it("reads the lifted 2026 envelope where the SDK moves client capabilities", () => {
    // The envelope lift deletes the reserved key from _meta and exposes it on mcpReq.envelope.
    const modernContext = {
      mcpReq: {
        envelope: {
          [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [TASKS_EXTENSION_ID]: {} } },
        },
      },
    };
    expect(contextSupportsTasks(modernContext)).toBe(true);
    expect(contextSupportsTasks({ mcpReq: { envelope: {} } })).toBe(false);
    // Legacy/direct calls still arrive as raw _meta.
    expect(contextSupportsTasks({ mcpReq: { _meta: taskCapabilitiesMeta() } })).toBe(true);
    expect(contextSupportsTasks(undefined)).toBe(false);
  });

  it("maps Workflow and report statuses onto the task lifecycle", () => {
    expect(mapWorkflowToTaskStatus("running", "running")).toBe("working");
    expect(mapWorkflowToTaskStatus("waiting", "awaiting_approval")).toBe("working");
    expect(mapWorkflowToTaskStatus("complete", "published")).toBe("completed");
    expect(mapWorkflowToTaskStatus("errored", "failed")).toBe("failed");
    expect(mapWorkflowToTaskStatus("complete", "expired")).toBe("failed");
    expect(mapWorkflowToTaskStatus("terminated", "running")).toBe("cancelled");
    expect(mapWorkflowToTaskStatus("running", "refused")).toBe("cancelled");
  });
});

describe("tasks/get", () => {
  it("returns working progress for the owner's run", async () => {
    const server = buildServer();
    const task = await callRaw(server, "tasks/get", { taskId: runId }, companyA) as {
      status: string; statusMessage: string; pollIntervalMs: number;
    };
    expect(task.status).toBe("working");
    expect(task.statusMessage).toBe("read-orders-page-3");
    expect(task.pollIntervalMs).toBeGreaterThan(0);
    expect((task as unknown as { _meta: { ui?: { resourceUri?: string } } })._meta.ui?.resourceUri)
      .toBe("ui://stockroom/task-status.html");
  });

  it("returns the finished report as the task result", async () => {
    fake.state.instanceStatus = { status: "complete" };
    const row = fake.state.reports[0];
    row.status = "awaiting_approval";
    row.currentStep = "complete";
    row.summary = summary;
    const server = buildServer();
    const task = await callRaw(server, "tasks/get", { taskId: runId }, companyA) as {
      status: string; result: { structuredContent: { summary: unknown } };
    };
    expect(task.status).toBe("completed");
    expect(task.result.structuredContent.summary).toEqual(summary);
    expect((task as unknown as { _meta: { ui?: { resourceUri?: string } } })._meta.ui?.resourceUri)
      .toBe("ui://stockroom/task-status.html");
  });

  it("refuses a task ID from another company with the same error as an unknown ID", async () => {
    const server = buildServer();
    await expect(callRaw(server, "tasks/get", { taskId: runId }, companyB)).rejects.toBeInstanceOf(ProtocolError);
    await expect(callRaw(server, "tasks/get", { taskId: runId }, companyB)).rejects.toThrow(/No task/);
    // An unknown ID gives the same message, so the response cannot confirm the ID exists.
    await expect(
      callRaw(server, "tasks/get", { taskId: "019b0000-0000-4000-8000-000000000099" }, companyA),
    ).rejects.toThrow(/No task/);
  });

  it("refuses a same-company non-admin who did not start the report", async () => {
    const server = buildServer();
    const otherUser: TenantContext = { ...companyA, userId: "user-9", role: "member" };
    await expect(callRaw(server, "tasks/get", { taskId: runId }, otherUser)).rejects.toThrow(/No task/);
  });
});

describe("tasks/cancel", () => {
  it("terminates the owner's Workflow run and returns an empty ack", async () => {
    const server = buildServer();
    const ack = await callRaw(server, "tasks/cancel", { taskId: runId }, companyA) as { resultType: string };
    expect(ack.resultType).toBe("complete");
    expect(fake.state.terminateCalls).toEqual([runId]);
  });

  it("refuses another company's task and never terminates its run", async () => {
    const server = buildServer();
    await expect(callRaw(server, "tasks/cancel", { taskId: runId }, companyB)).rejects.toThrow(/No task/);
    expect(fake.state.terminateCalls).toEqual([]);
  });
});

describe("generate_sales_report tool", () => {
  it("returns a task handle when the client declared Tasks support", async () => {
    const server = buildServer();
    const result = await callGenerateTool(server, companyA, taskCapabilitiesMeta()) as {
      resultType: string; taskId: string; status: string;
    };
    expect(result.resultType).toBe("task");
    expect(result.status).toBe("working");
    expect(result.taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect((result as unknown as { _meta: { ui?: { resourceUri?: string } } })._meta.ui?.resourceUri)
      .toBe("ui://stockroom/task-status.html");
    expect(fake.state.created).toHaveLength(1);
    expect(fake.state.created[0].id).toBe(result.taskId);
  });

  it("returns a task handle from the lifted modern envelope capabilities", async () => {
    const server = buildServer();
    const modernCtx = {
      http: { authInfo: authInfoFor(companyA) },
      mcpReq: {
        envelope: {
          [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [TASKS_EXTENSION_ID]: {} } },
        },
      },
    };
    const tools = (server as unknown as {
      _registeredTools: Record<string, { executor: (args: unknown, ctx: unknown) => Promise<unknown> }>;
    })._registeredTools;
    const result = await tools.generate_sales_report.executor({}, modernCtx) as { resultType: string; taskId: string };
    expect(result.resultType).toBe("task");
    expect(fake.state.created[0].id).toBe(result.taskId);
  });

  it("directs clients without Tasks support to the fallback tools and starts nothing", async () => {
    const server = buildServer();
    const result = await callGenerateTool(server, companyA, undefined) as { isError: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("start_sales_report");
    expect(fake.state.created).toEqual([]);
  });
});
