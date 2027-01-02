import { describe, expect, it } from "vitest";
import {
  buildReportSummary,
  checkApprovalAuthority,
  expireReportSql,
  getReportRowSql,
  insertReportSql,
  publishReportSql,
  readOrdersPageSql,
  refuseReportSql,
  saveReportSummarySql,
  updateReportProgressSql,
  type ReportPageResult,
} from "../src/sales-report.ts";
import { assertTenantScopedSql } from "../src/tenant-sql.ts";

const pageOne: ReportPageResult = {
  hasMore: true,
  orderCount: 1,
  revenue: "120.50",
  units: 3,
  monthly: [{ month: "2026-01", orders: 1, revenue: "120.50" }],
  byProduct: [{ productName: "Tea", units: 3, revenue: "120.50" }],
  byCustomer: [{ customerName: "Shop A", orders: 1, revenue: "120.50" }],
  lastOrderDate: "2026-01-10",
  lastOrderId: "o-1",
};
const pageTwo: ReportPageResult = {
  hasMore: false,
  orderCount: 1,
  revenue: "79.50",
  units: 2,
  monthly: [{ month: "2026-01", orders: 1, revenue: "79.50" }],
  byProduct: [{ productName: "Tea", units: 2, revenue: "79.50" }],
  byCustomer: [{ customerName: "Shop B", orders: 1, revenue: "79.50" }],
  lastOrderDate: "2026-01-11",
  lastOrderId: "o-2",
};

describe("sales report workflow helpers", () => {
  it("reduces saved page results into monthly, product and customer totals", () => {
    const summary = buildReportSummary([pageOne, pageTwo], "2025-01-12", "2026-01-12");
    expect(summary.totals).toEqual({ orderCount: 2, units: 5, revenue: 200 });
    expect(summary.monthly).toEqual([{ month: "2026-01", orders: 2, revenue: 200 }]);
    expect(summary.topProducts).toEqual([{ productName: "Tea", units: 5, revenue: 200 }]);
    expect(summary.topCustomers.map((c) => c.customerName)).toEqual(["Shop A", "Shop B"]);
    expect(summary.pageCount).toBe(2);
  });

  it("produces the same summary when the reduction is retried", () => {
    const pages = [pageOne, pageTwo];
    expect(buildReportSummary(pages, "2025-01-12", "2026-01-12")).toEqual(
      buildReportSummary(pages, "2025-01-12", "2026-01-12"),
    );
  });

  it("keeps every report statement bound to the verified company", () => {
    const orgId = "org-from-verified-token";
    const statements: Array<[string, unknown[]]> = [
      [insertReportSql, [orgId, crypto.randomUUID(), "user-1"]],
      [getReportRowSql, [orgId, crypto.randomUUID()]],
      [updateReportProgressSql, [orgId, crypto.randomUUID(), "running", "resolve-tenant", null]],
      [saveReportSummarySql, [orgId, crypto.randomUUID(), "awaiting_approval", "awaiting_approval", "{}"]],
      [publishReportSql, [orgId, crypto.randomUUID(), "user-1"]],
      [refuseReportSql, [orgId, crypto.randomUUID(), "Refused."]],
      [expireReportSql, [orgId, crypto.randomUUID(), "Expired."]],
      [readOrdersPageSql, [orgId, "2025-01-12", "2026-01-13", "0001-01-01", "", 501, 500]],
    ];
    for (const [sql, values] of statements) {
      expect(() => assertTenantScopedSql(sql, values, orgId)).not.toThrow();
      expect(() => assertTenantScopedSql(sql, values, "another-org")).toThrow();
    }
  });

  it("refuses publication when the approver loses admin or the starter loses membership", async () => {
    const members = new Map([
      ["company-a:approver", "admin"],
      ["company-a:starter", "member"],
    ]);
    const authDb = {
      prepare: (sql: string) => ({
        bind: (userId: string, orgId: string) => ({
          first: async () => {
            if (sql.includes("FROM tenants")) {
              return { tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" };
            }
            const role = members.get(`${orgId}:${userId}`);
            return role ? { role } : null;
          },
        }),
      }),
    } as unknown as D1Database;
    const env = { AUTH_DB: authDb } as never;

    expect(await checkApprovalAuthority(env, "company-a", "approver", "starter")).toMatchObject({ ok: true });

    members.set("company-a:approver", "member");
    expect(await checkApprovalAuthority(env, "company-a", "approver", "starter")).toMatchObject({
      ok: false, reason: "Publication refused: the approver is no longer an admin of this company.",
    });

    members.set("company-a:approver", "admin");
    members.delete("company-a:starter");
    expect(await checkApprovalAuthority(env, "company-a", "approver", "starter")).toMatchObject({
      ok: false, reason: "Publication refused: the user who started this report is no longer a member of this company.",
    });
  });
});
