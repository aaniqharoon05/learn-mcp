import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant.ts";
import { DRAFT_TTL_MS, getUserState, type DraftItem } from "../src/user-state.ts";

const actor: TenantContext = {
  userId: "alarm-user", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-alarm",
};

const item: DraftItem = {
  customerId: "11111111-1111-4111-8111-111111111111",
  productId: "22222222-2222-4222-8222-222222222222",
  quantity: 1,
};

describe("UserState draft expiry alarm", () => {
  it("schedules 24 hours from the last edit, reschedules if fired early, and clears a stale draft", async () => {
    const stub = getUserState(env.USER_STATE, actor);
    const draft = await stub.addToDraft(item);
    const alarmAt = await stub.getDraftAlarm();
    expect(alarmAt).toBe(draft.updatedAtMs + DRAFT_TTL_MS);
    expect(DRAFT_TTL_MS).toBe(24 * 60 * 60 * 1000);

    // Alarm fires before the draft is stale: keep it and wait for the deadline.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toMatchObject({ draftId: draft.draftId });
    expect(await stub.getDraftAlarm()).toBe(draft.updatedAtMs + DRAFT_TTL_MS);

    // Backdate the last edit to simulate 24 hours without requests, then fire the alarm.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE draft SET updated_at_ms = ? WHERE id = 1", Date.now() - DRAFT_TTL_MS - 1);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    expect(await stub.getDraftAlarm()).toBeNull();
  });

  it("cancels the alarm when the user clears the draft", async () => {
    const stub = getUserState(env.USER_STATE, { ...actor, userId: "alarm-clear-user" });
    await stub.addToDraft(item);
    expect(await stub.getDraftAlarm()).not.toBeNull();
    await stub.clearDraft();
    expect(await stub.getDraft()).toBeNull();
    expect(await stub.getDraftAlarm()).toBeNull();
  });
});
