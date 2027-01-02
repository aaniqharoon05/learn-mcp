import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName, type TenantContext } from "../src/tenant.ts";
import { getUserState, type DraftItem } from "../src/user-state.ts";

// Same user ID in two different companies: their drafts must never meet.
const companyA: TenantContext = {
  userId: "user-shared", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const companyB: TenantContext = {
  userId: "user-shared", orgId: "company-b", role: "admin", tier: "enterprise",
  databaseBindingName: "HYPERDRIVE_ENTERPRISE", requestId: "request-b",
};

const item: DraftItem = {
  customerId: "11111111-1111-4111-8111-111111111111",
  productId: "22222222-2222-4222-8222-222222222222",
  quantity: 2,
};

describe("UserState Durable Object isolation", () => {
  it("gives two companies with the same user ID separate objects and drafts", async () => {
    expect(tenantObjectName(companyA)).toBe("org:company-a:user:user-shared");
    expect(tenantObjectName(companyB)).toBe("org:company-b:user:user-shared");
    expect(tenantObjectName(companyA)).not.toBe(tenantObjectName(companyB));

    const stubA = getUserState(env.USER_STATE, companyA);
    const stubB = getUserState(env.USER_STATE, companyB);

    const [nameA, nameB] = await Promise.all([
      runInDurableObject(stubA, (instance) => instance.getObjectName()),
      runInDurableObject(stubB, (instance) => instance.getObjectName()),
    ]);
    expect(nameA).toBe(tenantObjectName(companyA));
    expect(nameB).toBe(tenantObjectName(companyB));

    await stubA.addToDraft(item);
    expect(await stubA.getDraft()).toMatchObject({ customerId: item.customerId, items: [item] });
    expect(await stubB.getDraft()).toBeNull();

    // The rate-limit counter belongs to the same object, not the other company.
    expect(await stubA.checkAndConsumeWrite()).toMatchObject({ allowed: true, remaining: 19 });
    expect(await stubB.checkAndConsumeWrite()).toMatchObject({ allowed: true, remaining: 19 });
  });
});
