export type TenantRole = "member" | "admin";
export type TenantTier = "shared" | "enterprise";

/** Resolved once at the authenticated request boundary and reused by handlers. */
export type TenantContext = Readonly<{
  userId: string;
  orgId: string;
  role: TenantRole;
  tier: TenantTier;
  databaseBindingName: "HYPERDRIVE_SHARED" | "HYPERDRIVE_ENTERPRISE";
  requestId: string;
}>;

/** Kept as an alias while existing step 06 database helpers are migrated. */
export type RequestActor = TenantContext;

export type TenantEnvelope = Readonly<{
  orgId: string;
  userId: string;
  requestId: string;
}>;

export class TenantAccessError extends Error {
  readonly status = 403;

  constructor(message = "You are not a member of the selected company.") {
    super(message);
    this.name = "TenantAccessError";
  }
}

/** Validate token-bound identity against live membership and trusted org metadata. */
export async function resolveTenantContext(
  identity: { userId: string; orgId: string; requestId: string },
  lookups: {
    membership(userId: string, orgId: string): Promise<{ role: string } | null>;
    route(orgId: string): Promise<{ tier: string; databaseBindingName: string } | null>;
  },
): Promise<TenantContext> {
  if (!identity.userId || !identity.orgId) throw new TenantAccessError("The access token is missing its user or company context.");

  const membership = await lookups.membership(identity.userId, identity.orgId);
  if (!membership || (membership.role !== "member" && membership.role !== "admin")) throw new TenantAccessError();

  const route = await lookups.route(identity.orgId);
  if (!route || !((route.tier === "shared" && route.databaseBindingName === "HYPERDRIVE_SHARED") || (route.tier === "enterprise" && route.databaseBindingName === "HYPERDRIVE_ENTERPRISE"))) throw new TenantAccessError("Company database routing is not configured.");
  return Object.freeze({ ...identity, role: membership.role, tier: route.tier as TenantTier, databaseBindingName: route.databaseBindingName as TenantContext["databaseBindingName"] });
}

function keyPart(value: string): string {
  if (!value || /[\u0000-\u001f]/.test(value)) throw new Error("Tenant key parts must be non-empty printable strings.");
  return encodeURIComponent(value);
}

export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!parts.length) throw new Error("A tenant key needs at least one purpose-specific part.");
  return [`org:${keyPart(ctx.orgId)}`, ...parts.map(keyPart)].join(":");
}

export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(ctx, "user", ctx.userId);
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

export function adminDenial(role: TenantRole): string | null {
  return role === "admin" ? null : "403 Forbidden: only company admins can perform this action.";
}

// Compatibility helpers retained for the earlier notes example.
export function tenantNotePrefix(ctx: Pick<TenantContext, "userId" | "orgId">): string {
  return `${tenantKey(ctx, "user", ctx.userId, "note")}:`;
}

export function tenantNoteKey(ctx: Pick<TenantContext, "userId" | "orgId">, noteId: string): string {
  return `${tenantNotePrefix(ctx)}${keyPart(noteId)}`;
}
