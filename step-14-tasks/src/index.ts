import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type AuthInfo, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, getAuthAdapter, type AuthBindings } from "./auth.ts";
import { adminDenial, resolveTenantContext, TenantAccessError, type TenantContext } from "./tenant.ts";
import { registerBusinessTools } from "./business-tools.ts";
import { registerDraftTools } from "./draft-tools.ts";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage, verifyEmailPage } from "./auth-pages.ts";
import { registerTenantTools } from "./tenant-tools.ts";
import { registerWidgetResources } from "./widgets.ts";
import { createStockroomSkills } from "./skills.ts";
import { registerPlaybookTool } from "./playbook.ts";
import { registerImportTools } from "./imports.ts";
import { registerReportTools } from "./report-tools.ts";
import { registerGenerateSalesReportTask } from "./generate-report-task.ts";
import {
  buildConfirmationInput,
  countReportOrders,
  createConfirmationCodec,
  registerTaskUpdateHandler,
} from "./task-confirmation.ts";
import { registerTaskHandlers } from "./tasks.ts";
import { handleOrderImportDlqMessage, handleOrderImportMessage, type ImportQueueBindings } from "./import-consumer.ts";
import { ORDER_IMPORTS_DLQ, ORDER_IMPORTS_QUEUE } from "./queue-names.ts";
// Durable Object and Workflow classes must be exported from the Worker's entry module.
export { UserState } from "./user-state.ts";
export { GenerateSalesReportWorkflow } from "./sales-report.ts";

const companyMembersOutputSchema = z.object({
  members: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string(), role: z.string() })),
  count: z.number().int(),
});
export const companyMembersInputSchema = z.object({}).strict();

export function createServer(
  auth?: ReturnType<typeof createAuth>,
  baseURL = "http://localhost",
  authDb: D1Database = env.AUTH_DB,
): McpServer {
  // HMAC-sealed requestState for large-report confirmations, bound to the
  // signed-in org and user and shared by every stateless Worker replica.
  const confirmationCodec = createConfirmationCodec(env.BETTER_AUTH_SECRET);
  const server = new McpServer({ name: "stockroom-step-14", version: "1.0.0" }, {
    requestState: { verify: confirmationCodec.verify },
  });
  registerBusinessTools(server, requestActor);
  registerDraftTools(server, requestActor);
  registerPlaybookTool(server, requestActor);
  registerImportTools(server, requestActor);
  // Step 13's plain start/status tools stay registered as the fallback for
  // clients that do not declare the Tasks extension.
  registerReportTools(server, requestActor, env.SALES_REPORT_WORKFLOW, authDb);
  registerTaskHandlers(server, requestActor, env.SALES_REPORT_WORKFLOW, async (ctx, actor, taskId, meta) =>
    buildConfirmationInput(confirmationCodec, ctx as never, actor, taskId, meta.months, meta.orderCount));
  registerTaskUpdateHandler(server, confirmationCodec, requestActor, env.SALES_REPORT_WORKFLOW, authDb);
  registerGenerateSalesReportTask(server, requestActor, env.SALES_REPORT_WORKFLOW, countReportOrders);
  if (auth) registerTenantTools(server, () => getAuthAdapter(auth), baseURL);
  registerWidgetResources(server);
  createStockroomSkills().attach(server);

  server.registerTool(
    "list_company_members",
    {
      description: "List the members of your company (user ID, name, email and role). Admins only.",
      inputSchema: companyMembersInputSchema,
      outputSchema: companyMembersOutputSchema,
      annotations: { title: "List Company Members", readOnlyHint: true },
    },
    async (_input, extra) => {
      const actor = requestActor(extra);
      const denial = adminDenial(actor.role);
      if (denial) return { isError: true, content: [{ type: "text", text: denial }] };
      const result = await env.AUTH_DB.prepare(
        `SELECT user.id AS userId, user.name AS name, user.email AS email, member.role AS role
         FROM member JOIN user ON user.id = member.userId
         WHERE member.organizationId = ?1 ORDER BY user.name`,
      ).bind(actor.orgId).all<{ userId: string; name: string; email: string; role: string }>();
      const output = companyMembersOutputSchema.parse({ members: result.results, count: result.results.length });
      return { content: [{ type: "text", text: `${output.count} company member(s).` }], structuredContent: output };
    },
  );
  return server;
}

function authOrigin(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  // Allow this step's Worker on any account's workers.dev subdomain.
  if (url.protocol === "https:" && /^learn-mcp-step-14\.[a-z0-9-]+\.workers\.dev$/.test(url.hostname)) {
    return url.origin;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && ["http:", "https:"].includes(url.protocol)) {
    return url.origin;
  }
  return null;
}

function requestActor(extra: { http?: { authInfo?: AuthInfo } }): TenantContext {
  const actor = extra.http?.authInfo?.extra?.tenant;
  if (!actor || typeof actor !== "object") {
    throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Authenticated user context is missing.");
  }
  return actor as TenantContext;
}

export default {
  fetch(request: Request, workerEnv: AuthBindings, _ctx: ExecutionContext) {
    const { pathname } = new URL(request.url);
    const origin = authOrigin(request.url);
    if (!origin) return new Response("This host is not configured for Stockroom authentication.", { status: 421 });
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage(request.url);
    if (request.method === "GET" && pathname === "/select-company") return selectCompanyPage();
    if (request.method === "GET" && pathname === "/accept-invitation") return acceptInvitationPage();
    if (request.method === "GET" && pathname === "/verify-email") return verifyEmailPage();

    if (pathname === "/mcp") {
      const auth = createAuth(workerEnv, origin);
      const protectedMcp = requireMcpAuth(
        auth,
        async (authenticatedRequest, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : "";
          const organizationClaim = claims["https://stockroom.example/organization_id"];
          const orgId = typeof organizationClaim === "string"
            ? organizationClaim
            : typeof claims.reference_id === "string" ? claims.reference_id : "";
          let tenant: TenantContext;
          const requestId = crypto.randomUUID();
          try {
            tenant = await resolveTenantContext(
              { userId, orgId, requestId },
              {
                membership: (memberUserId, memberOrgId) => workerEnv.AUTH_DB.prepare(
                  "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
                ).bind(memberUserId, memberOrgId).first<{ role: string }>(),
                route: async (tenantOrgId) => {
                  const row = await workerEnv.AUTH_DB.prepare(
                    "SELECT tier, database_binding_name AS databaseBindingName FROM tenants WHERE org_id = ?1 LIMIT 1",
                  ).bind(tenantOrgId).first<{ tier: string; databaseBindingName: string }>();
                  return row ?? null;
                },
              },
            );
          } catch (error) {
            if (!(error instanceof TenantAccessError)) throw error;
            console.warn("step14_mcp_tenant_rejected", { requestId, reason: error.message });
            return new Response(error.message, { status: error.status });
          }

          const authInfo: AuthInfo = {
            token: authenticatedRequest.headers.get("authorization")!.slice("Bearer ".length),
            clientId: typeof claims.client_id === "string" ? claims.client_id : "",
            scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
            ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
            resource: new URL(origin + "/mcp"),
            extra: { tenant },
          };
          const requestMcpHandler = createMcpHandler(() => createServer(auth, origin, workerEnv.AUTH_DB));
          return requestMcpHandler.fetch(authenticatedRequest, { authInfo });
        },
        { resource: new URL("/mcp", origin).href },
      );
      return protectedMcp(request).then((response) => {
        if (response.status === 403) {
          console.warn("step06_mcp_auth_gate_forbidden", {
            method: request.headers.get("mcp-method"),
            hasBearerToken: request.headers.get("authorization")?.startsWith("Bearer ") ?? false,
            authenticateChallenge: response.headers.has("www-authenticate"),
          });
        }
        return response;
      });
    }

    return createAuth(workerEnv, origin).handler(request);
  },
  async queue(batch: MessageBatch<unknown>, workerEnv: ImportQueueBindings) {
    if (batch.queue === ORDER_IMPORTS_QUEUE) {
      for (const message of batch.messages) await handleOrderImportMessage(message, workerEnv);
    } else if (batch.queue === ORDER_IMPORTS_DLQ) {
      for (const message of batch.messages) await handleOrderImportDlqMessage(message, workerEnv);
    } else {
      throw new Error(`Unexpected queue: ${batch.queue}`);
    }
  },
} satisfies ExportedHandler<ImportQueueBindings>;
