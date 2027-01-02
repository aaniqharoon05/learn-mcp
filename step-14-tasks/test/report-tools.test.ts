import { Client, StreamableHTTPClientTransport, type AuthInfo } from "@modelcontextprotocol/client";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  insertQueuedReportSql,
  markReportFailedSql,
  registerReportTools,
} from "../src/report-tools.ts";
import {
  approvalEventSchema,
  expireReportSql,
  publishReportSql,
  refuseReportSql,
  SALES_REPORT_APPROVAL_EVENT,
} from "../src/sales-report.ts";
import { assertTenantScopedSql } from "../src/tenant-sql.ts";
import type { TenantContext } from "../src/tenant.ts";

const fake = vi.hoisted(() => {
  type ReportRow = {
    orgId: string; reportId: string; startedBy: string; status: string;
    currentStep: string; summary: unknown; reason: string | null;
  };
  const state = {
    reports: [] as ReportRow[],
    created: [] as Array<{ id?: string; params?: unknown }>,
    instanceStatus: { status: "running" } as { status: string; error?: { name: string; message: string } },
    throwOnGet: false,
    throwOnCreate: false,
    terminated: [] as string[],
    sentEvents: [] as Array<{ id: string; type: string; payload: unknown }>,
    roles: { "company-a:user-1": "admin", "company-b:user-2": "admin" } as Record<string, string>,
  };
  return {
    state,
    async forTenant(actor: { orgId: string }, work: (client: unknown) => Promise<unknown>) {
      const client = {
        query: (sql: string, values: unknown[]) => {
          const [orgId] = values as [string, ...unknown[]];
          if (orgId !== actor.orgId) throw new Error("RLS would block this tenant.");
          if (sql.includes("INSERT INTO reports")) {
            const [, reportId, startedBy] = values as [string, string, string];
            if (!state.reports.some((row) => row.orgId === orgId && row.reportId === reportId)) {
              state.reports.push({ orgId, reportId, startedBy, status: "queued", currentStep: "queued", summary: null, reason: null });
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("SELECT status, current_step")) {
            const [, reportId] = values as [string, string];
            const found = state.reports.find((row) => row.orgId === orgId && row.reportId === reportId);
            if (!found) return { rows: [], rowCount: 0 };
            return {
              rows: [{
                status: found.status, current_step: found.currentStep,
                started_by_user_id: found.startedBy, summary: found.summary, reason: found.reason,
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("SET status = 'failed'")) {
            const [, reason, reportId] = values as [string, string, string];
            const found = state.reports.find((row) => row.orgId === orgId && row.reportId === reportId);
            if (found) { found.status = "failed"; found.reason = reason; }
            return { rows: [], rowCount: 0 };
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
    if (id !== runId || fake.state.throwOnGet) throw new Error("No such instance");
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
    resource: new URL("http://localhost/mcp"), extra: { tenant: actor },
  };
}

async function reportClient(actor: TenantContext) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-step-14", version: "1.0.0" });
    registerReportTools(server, () => actor, workflow as never, authDb);
    return server;
  });
  const client = new Client({ name: "report-tools-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(actor) }),
  });
  await client.connect(transport);
  return client;
}

beforeEach(() => {
  fake.state.reports.length = 0;
  fake.state.created.length = 0;
  fake.state.instanceStatus = { status: "running" };
  fake.state.throwOnGet = false;
  fake.state.throwOnCreate = false;
  fake.state.sentEvents.length = 0;
  fake.state.terminated.length = 0;
  fake.state.roles = { "company-a:user-1": "admin", "company-b:user-2": "admin" };
  fake.state.reports.push({
    orgId: "company-a", reportId: runId, startedBy: "user-1",
    status: "awaiting_approval", currentStep: "compute-and-save-report", summary, reason: null,
  });
});

describe("report tools", () => {
  it("starts a Workflow with the tenant envelope and returns its run ID right away", async () => {
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "start_sales_report", arguments: {} });
    expect(result.isError).toBeFalsy();
    const output = result.structuredContent as { runId: string; status: string };
    expect(output.status).toBe("queued");
    expect(output.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fake.state.created).toEqual([{
      id: output.runId,
      params: {
        reportId: output.runId,
        envelope: { orgId: "company-a", userId: "user-1", requestId: "request-a" },
      },
    }]);
    const tools = (await client.listTools()).tools;
    const start = tools.find((tool) => tool.name === "start_sales_report");
    expect(start?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it("returns the current step, error and short summary once finished", async () => {
    fake.state.instanceStatus = { status: "complete" };
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "get_report_status", arguments: { runId } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      runId, status: "complete", reportStatus: "awaiting_approval",
      currentStep: "compute-and-save-report", finished: true, summary,
    });
    expect(result._meta).toEqual({ cacheScope: "private" });
  });

  it("reports an errored run with its reason and no unfinished summary", async () => {
    fake.state.instanceStatus = { status: "errored", error: { name: "Error", message: "Neon unavailable" } };
    fake.state.reports[0].status = "running";
    fake.state.reports[0].summary = null;
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "get_report_status", arguments: { runId } });
    expect(result.structuredContent).toMatchObject({ status: "errored", finished: true, error: "Error: Neon unavailable" });
    expect((result.structuredContent as { summary?: unknown }).summary).toBeUndefined();
  });

  it("refuses another company's run and another user's run", async () => {
    const otherCompany = await reportClient(companyB);
    const crossTenant = await otherCompany.callTool({ name: "get_report_status", arguments: { runId } });
    expect(crossTenant.isError).toBe(true);
    expect((crossTenant.content as Array<{ text: string }>)[0].text).toContain("your company");

    const sameCompanyOtherUser = await reportClient({ ...companyA, userId: "user-2", role: "member" });
    const otherUser = await sameCompanyOtherUser.callTool({ name: "get_report_status", arguments: { runId } });
    expect(otherUser.isError).toBe(true);
    expect((otherUser.content as Array<{ text: string }>)[0].text).toContain("403 Forbidden");
  });

  it("marks the report failed if the Workflow cannot be started", async () => {
    fake.state.throwOnCreate = true;
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "start_sales_report", arguments: {} });
    expect(result.isError).toBe(true);
    const started = fake.state.reports.find((row) => row.reportId !== runId);
    expect(started?.status).toBe("failed");
    expect(started?.reason).toContain("could not be started");
  });

  it("sends the approval event for a live company admin", async () => {
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "approve_report", arguments: { runId } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ runId, status: "approval_sent" });
    expect(fake.state.sentEvents).toEqual([{
      id: runId,
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: { approverUserId: "user-1", requestId: "request-a" },
    }]);
    const tools = (await client.listTools()).tools;
    expect(tools.find((tool) => tool.name === "approve_report")?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: false,
    });
  });

  it("refuses a demoted admin, a non-admin, and another company's run", async () => {
    fake.state.roles = { "company-a:user-1": "member", "company-b:user-2": "admin" };
    const demoted = await reportClient(companyA);
    const denied = await demoted.callTool({ name: "approve_report", arguments: { runId } });
    expect(denied.isError).toBe(true);
    expect((denied.content as Array<{ text: string }>)[0].text).toContain("admin role was removed");

    fake.state.roles["company-a:user-1"] = "admin";
    const member = { ...companyA, role: "member" as const };
    const memberClient = await reportClient(member);
    expect((await memberClient.callTool({ name: "approve_report", arguments: { runId } })).isError).toBe(true);

    const otherCompany = await reportClient(companyB);
    expect((await otherCompany.callTool({ name: "approve_report", arguments: { runId } })).isError).toBe(true);
    expect(fake.state.sentEvents).toEqual([]);
  });

  it("refuses approval when the report is not awaiting it", async () => {
    fake.state.reports[0].status = "published";
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "approve_report", arguments: { runId } });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain("not waiting for approval");
    expect(fake.state.sentEvents).toEqual([]);
  });

  it("cancels the owner's run by terminating its Workflow instance", async () => {
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "cancel_sales_report", arguments: { runId } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ runId, status: "cancelled" });
    expect(fake.state.terminated).toEqual([runId]);
    const tools = (await client.listTools()).tools;
    expect(tools.find((tool) => tool.name === "cancel_sales_report")?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: true,
    });
  });

  it("refuses to cancel another company's run and never terminates its Workflow", async () => {
    const otherCompany = await reportClient(companyB);
    const result = await otherCompany.callTool({ name: "cancel_sales_report", arguments: { runId } });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain("your company");
    expect(fake.state.terminated).toEqual([]);
  });

  it("shows a refusal reason on a finished run", async () => {
    fake.state.reports[0].status = "refused";
    fake.state.reports[0].reason = "Publication refused: the approver is no longer an admin of this company.";
    fake.state.instanceStatus = {
      status: "errored",
      error: { name: "NonRetryableError", message: fake.state.reports[0].reason },
    };
    const client = await reportClient(companyA);
    const result = await client.callTool({ name: "get_report_status", arguments: { runId } });
    expect(result.structuredContent).toMatchObject({
      reportStatus: "refused", finished: true, error: `NonRetryableError: ${fake.state.reports[0].reason}`,
    });
  });

  it("keeps every report statement and approval event bound to the verified company", () => {
    const orgId = "company-a";
    const statements: Array<[string, unknown[]]> = [
      [insertQueuedReportSql, [orgId, runId, "user-1"]],
      [markReportFailedSql, [orgId, "Could not start.", runId]],
      [publishReportSql, [orgId, runId, "user-1"]],
      [refuseReportSql, [orgId, runId, "Refused."]],
      [expireReportSql, [orgId, runId, "Expired."]],
    ];
    for (const [sql, values] of statements) {
      expect(() => assertTenantScopedSql(sql, values, orgId)).not.toThrow();
      expect(() => assertTenantScopedSql(sql, values, "company-b")).toThrow();
    }
    expect(() => approvalEventSchema.parse({ approverUserId: "user-1", requestId: "request-a" })).not.toThrow();
    expect(() => approvalEventSchema.parse({ approverUserId: "user-1", orgId: "company-b" })).toThrow();
  });
});
