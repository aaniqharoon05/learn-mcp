import { describe, expect, it } from "vitest";
import {
  businessToolInputSchemas,
  compareInputSchema,
  createOrderInput,
  listOrdersInput,
  questionInputSchema,
  salesSummaryInput,
} from "../src/business-tools.ts";
import {
  adminDenial,
  resolveTenantContext,
  TenantAccessError,
  tenantEnvelope,
  tenantKey,
  tenantNoteKey,
  tenantNotePrefix,
  tenantObjectName,
  type TenantContext,
} from "../src/tenant.ts";

const identity = { userId: "user-a", orgId: "company-a", requestId: "request-1" };

function lookups(membership: { role: string } | null, tier = "shared") {
  return {
    membership: async () => membership,
    route: async () => ({ tier, databaseBindingName: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE_SHARED" }),
  };
}

describe("tenant request context", () => {
  it("uses the company from token identity and the current membership role", async () => {
    const ctx = await resolveTenantContext(identity, lookups({ role: "member" }, "enterprise"));
    expect(ctx).toEqual({ ...identity, role: "member", tier: "enterprise", databaseBindingName: "HYPERDRIVE_ENTERPRISE" });
  });

  it("rejects a removed member even when their token still names the company", async () => {
    await expect(resolveTenantContext(identity, lookups(null))).rejects.toBeInstanceOf(TenantAccessError);
  });

  it("uses a demoted role from the live membership row for admin authorization", async () => {
    const currentMembership = { role: "admin" as string };
    const lookup = {
      membership: async () => ({ role: currentMembership.role }),
      route: async () => ({ tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" }),
    };
    const firstRequest = await resolveTenantContext(identity, lookup);
    expect(adminDenial(firstRequest.role)).toBeNull();

    currentMembership.role = "member";
    const nextRequest = await resolveTenantContext(identity, lookup);
    expect(adminDenial(nextRequest.role)).toContain("403 Forbidden");
  });

  it("never accepts a company or user override in business tool arguments", () => {
    const validInputs = [
      { question: "monthly_revenue" },
      { by: "month" },
      {},
      { customerId: "123e4567-e89b-42d3-a456-426614174000", items: [{ productId: "123e4567-e89b-42d3-a456-426614174001", quantity: 1 }] },
      { question: "monthly_revenue" },
    ];
    const schemas = [questionInputSchema, salesSummaryInput, listOrdersInput, createOrderInput, compareInputSchema];
    expect(schemas).toHaveLength(businessToolInputSchemas.length);
    schemas.forEach((schema, index) => {
      expect(schema.safeParse(validInputs[index]).success).toBe(true);
      for (const tenantOverride of [
        { org_id: "company-b" }, { user_id: "user-b" }, { orgId: "company-b" }, { userId: "user-b" },
      ]) {
        expect(schema.safeParse({ ...validInputs[index], ...tenantOverride }).success).toBe(false);
      }
    });
  });
});

describe("tenant-scoped names and envelopes", () => {
  const ctx: TenantContext = {
    ...identity,
    role: "admin",
    tier: "shared",
    databaseBindingName: "HYPERDRIVE_SHARED",
  };

  it("separates KV and Durable Object names by company and user", () => {
    const anotherCompany = { ...ctx, orgId: "company-b" };
    const anotherUser = { ...ctx, userId: "user-b" };
    expect(tenantKey(ctx, "settings")).toBe("org:company-a:settings");
    expect(tenantKey(ctx, "settings")).not.toBe(tenantKey(anotherCompany, "settings"));
    expect(tenantObjectName(ctx)).toBe("org:company-a:user:user-a");
    expect(tenantObjectName(ctx)).not.toBe(tenantObjectName(anotherUser));
  });

  it("builds a background envelope without carrying a stale role or tier", () => {
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "company-a", userId: "user-a", requestId: "request-1" });
  });

  it("keeps earlier user-note keys tenant scoped", () => {
    const noteId = "123e4567-e89b-42d3-a456-426614174000";
    const otherUser: TenantContext = { ...ctx, userId: "user-b", role: "member" };
    const storage = new Map<string, string>();
    storage.set(tenantNoteKey(ctx, noteId), "private note");
    expect(tenantNotePrefix(otherUser)).not.toBe(tenantNotePrefix(ctx));
    expect(storage.get(tenantNoteKey(otherUser, noteId))).toBeUndefined();
    expect(storage.get(tenantNoteKey(ctx, noteId))).toBe("private note");
  });
});
