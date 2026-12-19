import { expect, it } from "vitest";
import { adminDenial, tenantNoteKey, tenantNotePrefix, type RequestActor } from "../src/tenant.ts";

it("does not let one user read another user's note", async () => {
  const owner: RequestActor = { userId: "user-a", orgId: "company-a", role: "admin" };
  const otherUser: RequestActor = { userId: "user-b", orgId: "company-a", role: "member" };
  const noteId = "123e4567-e89b-42d3-a456-426614174000";
  const storage = new Map<string, string>();
  storage.set(tenantNoteKey(owner, noteId), "private note");

  expect(tenantNotePrefix(otherUser)).not.toBe(tenantNotePrefix(owner));
  expect(storage.get(tenantNoteKey(otherUser, noteId))).toBeUndefined();
  expect(storage.get(tenantNoteKey(owner, noteId))).toBe("private note");
});

it("denies a member the admin-only company members tool", () => {
  expect(adminDenial("member")).toBe(
    "403 Forbidden: only company admins can list members.",
  );
  expect(adminDenial("admin")).toBeNull();
});
