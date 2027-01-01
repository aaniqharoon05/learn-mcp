import { Client, StreamableHTTPClientTransport, type AuthInfo } from "@modelcontextprotocol/client";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getImportFailuresSql, getImportStatusSql, registerImportTools } from "../src/imports.ts";
import { assertTenantScopedSql } from "../src/tenant-sql.ts";
import type { TenantContext } from "../src/tenant.ts";

const db = vi.hoisted(() => {
  type ImportRecord = {
    orgId: string; importId: string; startedBy: string; status: string; reason: string | null;
    totalRows: number; succeededRows: number; failedRows: number;
  };
  const state = {
    imports: [] as ImportRecord[],
    failures: [] as Array<{ orgId: string; importId: string; rowNumber: number; reason: string }>,
  };
  return {
    state,
    async forTenant(actor: { orgId: string }, work: (client: unknown) => Promise<unknown>) {
      const client = {
        query: (sql: string, values: unknown[]) => {
          const [orgId] = values as [string, ...unknown[]];
          if (orgId !== actor.orgId) throw new Error("RLS would block this tenant.");
          if (sql === getImportStatusSql) {
            const [, importId, userId] = values as [string, string, string];
            const found = state.imports.find((row) =>
              row.orgId === orgId && row.importId === importId && row.startedBy === userId);
            if (!found) return { rows: [], rowCount: 0 };
            return {
              rows: [{
                status: found.status, reason: found.reason, total_rows: found.totalRows,
                succeeded_rows: found.succeededRows, failed_rows: found.failedRows,
              }],
              rowCount: 1,
            };
          }
          if (sql === getImportFailuresSql) {
            const [, importId, limit] = values as [string, string, number];
            const rows = state.failures
              .filter((row) => row.orgId === orgId && row.importId === importId)
              .sort((a, b) => a.rowNumber - b.rowNumber)
              .slice(0, limit)
              .map((row) => ({ row_number: row.rowNumber, reason: row.reason }));
            return { rows, rowCount: rows.length };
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

vi.mock("../src/database.ts", () => ({
  forTenant: db.forTenant,
  tenantQuery: db.tenantQuery,
}));

const companyA: TenantContext = {
  userId: "user-1", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const importId = "019b0000-0000-4000-8000-000000000001";

function authInfoFor(actor: TenantContext): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["mcp"],
    resource: new URL("http://localhost/mcp"),
    extra: { tenant: actor },
  };
}

async function statusClient(actor: TenantContext) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-step-13", version: "1.0.0" });
    registerImportTools(server, () => actor);
    return server;
  });
  const client = new Client({ name: "import-status-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(actor) }),
  });
  await client.connect(transport);
  return client;
}

beforeEach(() => {
  db.state.imports.length = 0;
  db.state.failures.length = 0;
  db.state.imports.push({
    orgId: "company-a", importId, startedBy: "user-1",
    status: "completed_with_errors", reason: null, totalRows: 12, succeededRows: 9, failedRows: 3,
  });
  for (const rowNumber of [2, 5, 9]) {
    db.state.failures.push({ orgId: "company-a", importId, rowNumber, reason: "Unknown product name: Gadget" });
  }
});

describe("get_import_status", () => {
  it("reports counts, finished state and failed-row reasons", async () => {
    const client = await statusClient(companyA);
    const result = await client.callTool({ name: "get_import_status", arguments: { importId } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      importId, status: "completed_with_errors", finished: true,
      totalRows: 12, rowsDone: 9, rowsFailed: 3, failuresOmitted: 0,
      failures: [
        { rowNumber: 2, reason: "Unknown product name: Gadget" },
        { rowNumber: 5, reason: "Unknown product name: Gadget" },
        { rowNumber: 9, reason: "Unknown product name: Gadget" },
      ],
    });
    expect(result._meta).toEqual({ cacheScope: "private" });
  });

  it("caps the failure list and reports how many were omitted", async () => {
    db.state.imports[0].totalRows = 40;
    db.state.imports[0].succeededRows = 10;
    db.state.imports[0].failedRows = 30;
    for (let rowNumber = 10; rowNumber <= 36; rowNumber++) {
      db.state.failures.push({ orgId: "company-a", importId, rowNumber, reason: "Invalid row: quantity" });
    }
    const client = await statusClient(companyA);
    const result = await client.callTool({ name: "get_import_status", arguments: { importId } });
    expect(result.structuredContent).toMatchObject({ rowsFailed: 30, failuresOmitted: 20 });
    expect((result.structuredContent as { failures: unknown[] }).failures.length).toBe(10);
    expect((result.structuredContent as { message: string }).message).toContain("20 more");
  });

  it("hides another user's import in the same company", async () => {
    const otherUser = { ...companyA, userId: "user-2" };
    const client = await statusClient(otherUser);
    const result = await client.callTool({ name: "get_import_status", arguments: { importId } });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain("No import with that ID was found for your account");
  });

  it("reports an unfinished import while it is still processing", async () => {
    db.state.imports[0].status = "processing";
    db.state.imports[0].succeededRows = 4;
    db.state.imports[0].failedRows = 0;
    db.state.failures.length = 0;
    const client = await statusClient(companyA);
    const result = await client.callTool({ name: "get_import_status", arguments: { importId } });
    expect(result.structuredContent).toMatchObject({
      status: "processing", finished: false, rowsDone: 4, rowsFailed: 0, failures: [],
    });
  });

  it("keeps both status queries scoped to the verified company", () => {
    for (const sql of [getImportStatusSql, getImportFailuresSql]) {
      expect(() => assertTenantScopedSql(sql, ["company-a", importId, "user-1"], "company-a")).not.toThrow();
      expect(() => assertTenantScopedSql(sql, ["company-b", importId, "user-1"], "company-a")).toThrow();
    }
  });
});
