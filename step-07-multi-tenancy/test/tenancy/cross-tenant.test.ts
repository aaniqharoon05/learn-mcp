import { describe, expect, it } from "vitest";
import { listOrdersInput, reviewedBusinessQueries } from "../../src/business-tools.ts";
import { assertTenantPolicyExpressions, assertTenantScopedSql } from "../../src/tenant-sql.ts";
import {
  resolveTenantContext,
  TenantAccessError,
  tenantKey,
  tenantNoteKey,
  type TenantContext,
} from "../../src/tenant.ts";

const companyA: TenantContext = {
  userId: "user-a", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const companyB: TenantContext = {
  userId: "user-b", orgId: "company-b", role: "admin", tier: "enterprise",
  databaseBindingName: "HYPERDRIVE_ENTERPRISE", requestId: "request-b",
};

describe("cross-tenant isolation", () => {
  it("keeps shared and dedicated companies on distinct tenant routes", () => {
    expect(companyA.databaseBindingName).not.toBe(companyB.databaseBindingName);
    expect(tenantKey(companyA, "settings")).toBe("org:company-a:settings");
    expect(tenantKey(companyA, "settings")).not.toBe(tenantKey(companyB, "settings"));
  });

  it("rejects a guessed company-B order from company A", () => {
    expect(listOrdersInput.safeParse({ orderId: "company-b-order" }).success).toBe(false);
    for (const [name, sql] of Object.entries(reviewedBusinessQueries)) {
      expect(() => assertTenantScopedSql(sql, [companyB.orgId, 10], companyA.orgId), name)
        .toThrow("Business query is missing its verified tenant predicate.");
    }
  });

  it("keeps notes, settings and future resource identifiers under the company prefix", () => {
    const noteId = "11111111-1111-4111-8111-111111111111";
    const companyAKeys = [tenantNoteKey(companyA, noteId), tenantKey(companyA, "settings"), tenantKey(companyA, "resource", "orders")];
    const companyBKeys = [tenantNoteKey(companyB, noteId), tenantKey(companyB, "settings"), tenantKey(companyB, "resource", "orders")];
    expect(new Set(companyAKeys).size).toBe(companyAKeys.length);
    expect(companyAKeys.every((key) => key.startsWith("org:company-a:"))).toBe(true);
    expect(companyAKeys.some((key) => companyBKeys.includes(key))).toBe(false);
  });

  it("fails closed when a query loses its WHERE tenant predicate, even with RLS", () => {
    expect(() => assertTenantScopedSql("SELECT * FROM orders", [companyA.orgId], companyA.orgId))
      .toThrow("Business query is missing its verified tenant predicate.");
    expect(() => assertTenantPolicyExpressions(
      "org_id = current_setting('app.tenant_id', true)",
      "org_id = current_setting('app.tenant_id', true)",
    )).not.toThrow();
  });

  it("does not let a company-A user switch to a company they do not belong to", async () => {
    await expect(resolveTenantContext(
      { userId: companyA.userId, orgId: companyB.orgId, requestId: "switch-attempt" },
      {
        membership: async (userId, orgId) => userId === companyB.userId && orgId === companyB.orgId ? { role: "admin" } : null,
        route: async () => ({ tier: "enterprise", databaseBindingName: "HYPERDRIVE_ENTERPRISE" }),
      },
    )).rejects.toBeInstanceOf(TenantAccessError);
  });

  it("denies a removed member on the next request even when their token remains valid", async () => {
    let memberExists = true;
    const lookups = {
      membership: async () => memberExists ? { role: "member" } : null,
      route: async () => ({ tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" }),
    };
    await expect(resolveTenantContext(companyA, lookups)).resolves.toMatchObject({ orgId: companyA.orgId });
    memberExists = false;
    await expect(resolveTenantContext(companyA, lookups)).rejects.toBeInstanceOf(TenantAccessError);
  });
});
