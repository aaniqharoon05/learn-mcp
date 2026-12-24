import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type AuthInfo, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, type AuthBindings } from "./auth.ts";
import { adminDenial, type RequestActor } from "./tenant.ts";
import { registerBusinessTools } from "./business-tools.ts";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages.ts";

const companyMembersOutputSchema = z.object({
  members: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string(), role: z.string() })),
  count: z.number().int(),
});

export function createServer(): McpServer {
  const server = new McpServer({ name: "stockroom-step-06", version: "1.0.0" });
  registerBusinessTools(server, requestActor);

  server.registerTool(
    "list_company_members",
    {
      description: "List the members of your company. Admins only.",
      inputSchema: z.object({}),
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

const mcpHandler = createMcpHandler(createServer);

function authOrigin(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.hostname === "learn-mcp-step-06.aaniq-mcp.workers.dev" && url.protocol === "https:") {
    return url.origin;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && ["http:", "https:"].includes(url.protocol)) {
    return url.origin;
  }
  return null;
}

function requestActor(extra: { http?: { authInfo?: AuthInfo } }): RequestActor {
  const actor = extra.http?.authInfo?.extra?.actor;
  if (!actor || typeof actor !== "object") {
    throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Authenticated user context is missing.");
  }
  return actor as RequestActor;
}

export default {
  fetch(request: Request, workerEnv: AuthBindings, _ctx: ExecutionContext) {
    const { pathname } = new URL(request.url);
    const origin = authOrigin(request.url);
    if (!origin) return new Response("This host is not configured for Stockroom authentication.", { status: 421 });
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage(request.url);
    if (request.method === "GET" && pathname === "/select-company") return selectCompanyPage();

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
          if (!userId || !orgId) {
            console.warn("step06_mcp_auth_context_missing", { hasUserId: Boolean(userId), hasOrganizationId: Boolean(orgId) });
            return new Response("The access token is missing its user or company context.", { status: 403 });
          }

          const membership = await workerEnv.AUTH_DB.prepare(
            "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
          ).bind(userId, orgId).first<{ role: string }>();
          if (!membership || (membership.role !== "member" && membership.role !== "admin")) {
            console.warn("step06_mcp_auth_membership_rejected", { membershipFound: Boolean(membership) });
            return new Response("You are not a member of the selected company.", { status: 403 });
          }

          const authInfo: AuthInfo = {
            token: authenticatedRequest.headers.get("authorization")!.slice("Bearer ".length),
            clientId: typeof claims.client_id === "string" ? claims.client_id : "",
            scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
            ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
            resource: new URL(origin + "/mcp"),
            extra: { actor: { userId, orgId, role: membership.role } satisfies RequestActor },
          };
          return mcpHandler.fetch(authenticatedRequest, { authInfo });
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
} satisfies ExportedHandler<AuthBindings>;
