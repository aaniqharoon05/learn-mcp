export type TenantRole = "member" | "admin";

export type RequestActor = {
  userId: string;
  orgId: string;
  role: TenantRole;
};

export function tenantNotePrefix(actor: Pick<RequestActor, "userId" | "orgId">): string {
  return `org:${actor.orgId}:user:${actor.userId}:note:`;
}

export function tenantNoteKey(
  actor: Pick<RequestActor, "userId" | "orgId">,
  noteId: string,
): string {
  return `${tenantNotePrefix(actor)}${noteId}`;
}

export function adminDenial(role: TenantRole): string | null {
  return role === "admin" ? null : "403 Forbidden: only company admins can list members.";
}
