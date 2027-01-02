import type { AuthAdapter } from "./auth.ts";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import { checkWriteRateLimit } from "./rate-limit.ts";
import { adminDenial, tenantKey, type TenantContext } from "./tenant.ts";

const emptyInput = z.object({}).strict();
const companyOutput = z.object({
  companies: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string(), role: z.string() })),
  reconnectMessage: z.string(),
});
const settingsOutput = z.object({
  orgId: z.string(), currency: z.string().length(3), fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.string(),
});
const settingsInput = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  salesThreshold: z.number().nonnegative().max(9999999999.99).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: "Provide at least one setting to update." });
const inviteInput = z.object({
  email: z.string().email().max(320),
  role: z.literal("member").default("member"),
}).strict();
const invitationOutput = z.object({ id: z.string(), email: z.string(), role: z.string(), acceptUrl: z.string() });
const removeInput = z.object({ email: z.string().email().max(320) }).strict();
const removalOutput = z.object({ email: z.string(), removed: z.literal(true), message: z.string() });

type AuthRecord = { id: string; organizationId: string; userId: string; role: string; email?: string };
type InvitationRecord = { id: string; email: string; role: string; organizationId: string; inviterId: string; status: string; expiresAt: Date; createdAt: Date };

function privateResult<T extends Record<string, unknown>>(result: T) {
  return { ...result, _meta: { cacheScope: "private" } };
}

function actorFrom(extra: { http?: { authInfo?: AuthInfo } }): TenantContext {
  const actor = extra.http?.authInfo?.extra?.tenant;
  if (!actor || typeof actor !== "object") throw new Error("Authenticated user context is missing.");
  return actor as TenantContext;
}

function requireAdmin(actor: TenantContext): void {
  const denial = adminDenial(actor.role);
  if (denial) throw new Error(denial);
}

function textError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

async function readSettings(actor: TenantContext) {
  const key = tenantKey(actor, "settings");
  const cached = await env.SETTINGS.get(key, "json");
  if (cached) return settingsOutput.parse(cached);
  const rows = await forTenant(actor, async (client) => {
    const result = await tenantQuery(client, actor.orgId,
      "SELECT org_id AS \"orgId\", currency, fiscal_year_start_month AS \"fiscalYearStartMonth\", sales_threshold::text AS \"salesThreshold\" FROM company_settings WHERE org_id = $1",
      [actor.orgId]);
    return result.rows as Array<Record<string, unknown>>;
  });
  const settings = settingsOutput.parse(rows[0] ?? {
    orgId: actor.orgId, currency: "USD", fiscalYearStartMonth: 1, salesThreshold: "1000.00",
  });
  await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: 60 });
  return settings;
}

export function registerTenantTools(
  server: McpServer,
  getAuthAdapter: () => Promise<AuthAdapter>,
  invitationBaseUrl: string,
) {
  server.registerTool("list_my_companies", {
    description: "List the companies you belong to. This cannot switch the company for this MCP token; reconnect and choose another company to work there.",
    inputSchema: emptyInput,
    outputSchema: companyOutput,
    annotations: { title: "List My Companies", readOnlyHint: true },
  }, async (_input, extra) => {
    const actor = actorFrom(extra);
    const adapter = await getAuthAdapter();
    const memberships = await adapter.findMany<AuthRecord>({ model: "member", where: [{ field: "userId", value: actor.userId }] });
    const companies = await Promise.all(memberships.map(async (membership) => {
      const company = await adapter.findOne<{ id: string; name: string; slug: string }>({
        model: "organization", where: [{ field: "id", value: membership.organizationId }],
      });
      return company ? { id: company.id, name: company.name, slug: company.slug, role: membership.role } : null;
    }));
    const output = companyOutput.parse({
      companies: companies.filter((company): company is NonNullable<typeof company> => company !== null),
      reconnectMessage: "To work in another company, reconnect and choose it during sign-in. No tool changes the company selected by this token.",
    });
    const companyText = output.companies.length === 0
      ? "No companies are linked to this account."
      : output.companies.map((company) => `${company.name} (${company.slug}) — ${company.role}`).join("; ");
    return privateResult({ content: [{ type: "text" as const, text: `Companies: ${companyText}. ${output.reconnectMessage}` }], structuredContent: output });
  });

  server.registerTool("get_company_settings", {
    description: "Get the current settings for the company selected by this connection.",
    inputSchema: emptyInput, outputSchema: settingsOutput,
    annotations: { title: "Get Company Settings", readOnlyHint: true },
  }, async (_input, extra) => {
    const output = await readSettings(actorFrom(extra));
    return privateResult({ content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output });
  });

  server.registerTool("update_company_settings", {
    description: "Update this company's currency (3 uppercase letters), fiscal-year start month (1–12), or sales threshold (0 to 9999999999.99). Admins only; provide at least one field.",
    inputSchema: settingsInput, outputSchema: settingsOutput,
    annotations: { title: "Update Company Settings", readOnlyHint: false, destructiveHint: false },
  }, async (input, extra) => {
    const actor = actorFrom(extra);
    const limited = await checkWriteRateLimit(actor);
    if (limited) return limited;
    try {
      requireAdmin(actor);
      const output = await forTenant(actor, async (client) => {
        const current = await tenantQuery(client, actor.orgId, "SELECT currency, fiscal_year_start_month AS \"fiscalYearStartMonth\", sales_threshold::text AS \"salesThreshold\" FROM company_settings WHERE org_id = $1", [actor.orgId]);
        const existing = current.rows[0] ?? { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: "1000.00" };
        const result = await tenantQuery(client, actor.orgId,
          `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency,
             fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
             sales_threshold = EXCLUDED.sales_threshold, updated_at = now()
           RETURNING org_id AS \"orgId\", currency, fiscal_year_start_month AS \"fiscalYearStartMonth\", sales_threshold::text AS \"salesThreshold\"`,
          [actor.orgId, input.currency ?? existing.currency, input.fiscalYearStartMonth ?? existing.fiscalYearStartMonth, input.salesThreshold ?? existing.salesThreshold]);
        return settingsOutput.parse(result.rows[0]);
      });
      await env.SETTINGS.delete(tenantKey(actor, "settings"));
      return privateResult({ content: [{ type: "text" as const, text: "Company settings updated." }], structuredContent: output });
    } catch (error) {
      return textError(error instanceof Error ? error.message : "Could not update company settings.");
    }
  });

  server.registerTool("invite_member", {
    description: "Invite a verified-email user (at most 320 characters) as a `member` of this company. Admins only. The server sends no email; return the acceptance page URL to the invitee.",
    inputSchema: inviteInput, outputSchema: invitationOutput,
    annotations: { title: "Invite Member", readOnlyHint: false, destructiveHint: false },
  }, async (input, extra) => {
    const actor = actorFrom(extra);
    const limited = await checkWriteRateLimit(actor);
    if (limited) return limited;
    try {
      requireAdmin(actor);
      const adapter = await getAuthAdapter();
      const current = await adapter.findOne<AuthRecord>({ model: "member", where: [{ field: "userId", value: actor.userId }, { field: "organizationId", value: actor.orgId }] });
      if (!current || current.role !== "admin") return textError("403 Forbidden: your admin membership is no longer active.");
      const invitedUser = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: input.email.toLowerCase() }] });
      const existing = invitedUser ? await adapter.findOne<AuthRecord>({ model: "member", where: [{ field: "organizationId", value: actor.orgId }, { field: "userId", value: invitedUser.id }] }) : null;
      if (existing) return textError("That user is already a member of this company.");
      const invitation = await adapter.create<InvitationRecord, InvitationRecord>({
        model: "invitation", data: {
          email: input.email.toLowerCase(), role: "member", organizationId: actor.orgId,
          inviterId: actor.userId, status: "pending", expiresAt: new Date(Date.now() + 172800000), createdAt: new Date(),
        },
      });
      const output = invitationOutput.parse({ id: invitation.id, email: input.email.toLowerCase(), role: "member", acceptUrl: `${invitationBaseUrl}/accept-invitation?invitation=${encodeURIComponent(invitation.id)}` });
      return privateResult({ content: [{ type: "text" as const, text: `Invitation created. The invitee must sign in and accept it at ${output.acceptUrl}.` }], structuredContent: output });
    } catch (error) {
      return textError(error instanceof Error ? error.message : "Could not create invitation.");
    }
  });

  server.registerTool("remove_member", {
    description: "Remove a member from this company by their email (at most 320 characters). Admins only; you cannot remove yourself, and their next MCP call is denied.",
    inputSchema: removeInput, outputSchema: removalOutput,
    annotations: { title: "Remove Member", readOnlyHint: false, destructiveHint: true },
  }, async (input, extra) => {
    const actor = actorFrom(extra);
    const limited = await checkWriteRateLimit(actor);
    if (limited) return limited;
    try {
      requireAdmin(actor);
      const adapter = await getAuthAdapter();
      const current = await adapter.findOne<AuthRecord>({ model: "member", where: [{ field: "userId", value: actor.userId }, { field: "organizationId", value: actor.orgId }] });
      if (!current || current.role !== "admin") return textError("403 Forbidden: your admin membership is no longer active.");
      const user = await adapter.findOne<{ id: string; email: string }>({ model: "user", where: [{ field: "email", value: input.email.toLowerCase() }] });
      if (!user) return textError("Member not found.");
      const member = await adapter.findOne<AuthRecord>({ model: "member", where: [{ field: "userId", value: user.id }, { field: "organizationId", value: actor.orgId }] });
      if (!member) return textError("Member not found.");
      if (member.userId === actor.userId) return textError("You cannot remove yourself with this tool.");
      await adapter.delete({ model: "member", where: [{ field: "id", value: member.id }, { field: "organizationId", value: actor.orgId }] });
      const output = removalOutput.parse({ email: user.email, removed: true, message: "The member was removed and loses access on their next call." });
      return privateResult({ content: [{ type: "text" as const, text: output.message }], structuredContent: output });
    } catch (error) {
      return textError(error instanceof Error ? error.message : "Could not remove member.");
    }
  });
}
