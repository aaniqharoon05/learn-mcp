import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import type { DBAdapter } from "better-auth";
import { jwt, organization } from "better-auth/plugins";

export type AuthBindings = {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
  SETTINGS: KVNamespace;
};

export type AuthAdapter = Pick<DBAdapter, "create" | "findOne" | "findMany" | "delete">;

export async function getAuthAdapter(auth: { $context: Promise<unknown> }): Promise<AuthAdapter> {
  const context = await auth.$context as { adapter: DBAdapter };
  return context.adapter;
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
  fetchResource: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("CIMD resources must use credential-free HTTPS URLs.");
  }
  const response = await fetchResource(url, { ...init, redirect: "manual" });
  // Never follow client-controlled redirects while retrieving a CIMD document
  // or its jwks_uri. 304 is deliberately allowed for conditional revalidation.
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    throw new Error(`CIMD resource redirects are not allowed (HTTP ${response.status}).`);
  }
  return response;
}

export function isAllowedCimdDocument(clientIdUrl: string): boolean {
  try {
    const url = new URL(clientIdUrl);
    // The Worker fetch API does not expose DNS resolution and connection
    // pinning. Limit unauthenticated CIMD lookups to the two clients this step
    // supports, so arbitrary client IDs cannot turn the Worker into a fetch proxy.
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "claude.ai" || url.hostname === "chatgpt.com")
    );
  } catch {
    return false;
  }
}

export function createPlugins(resource: string) {
  return [
    // Keep Better Auth's /token route disabled: MCP's OAuth token endpoint is
    // owned by mcp() at /oauth2/token, and the JWT plugin must not set a
    // session-JWT response header.
    jwt({ disableSettingJwtHeader: true }),
    organization({
      // Companies are created by the server on first sign-in, not by a
      // user-supplied organization name. New company creators are admins.
      allowUserToCreateOrganization: false,
      creatorRole: "admin",
      requireEmailVerificationOnInvitation: true,
    }),
    sso({
      // A provider linked to an organization adds SSO users as members.
      // SSO proves identity; Stockroom's own role checks still authorize tools.
      domainVerification: { enabled: true },
      // A provider linked to an organization provisions new SSO users there;
      // staff never get admin rights merely because they used company SSO.
      organizationProvisioning: { defaultRole: "member" },
    }),
    mcp({
      // This exact URL becomes the token audience and protected resource ID.
      resource,
      // Preserve the selected company in the signed access token. The
      // resource-server verifier exposes this custom claim consistently even
      // when the standard reference_id claim is omitted from the JWT.
      customAccessTokenClaims: ({ referenceId }) =>
        referenceId ? { "https://stockroom.example/organization_id": referenceId } : {},
      // Store the active company as OAuth reference_id; it is signed into the
      // access token and cannot be supplied by an MCP tool argument.
      clientReference: ({ session }) => session?.activeOrganizationId as string | undefined,
      // Choose a company after login when no active company is set, and scope
      // consent/tokens to that company reference.
      postLogin: {
        page: "/select-company",
        shouldRedirect: ({ session }) => !session.activeOrganizationId,
        consentReferenceId: ({ session }) => session.activeOrganizationId as string | undefined,
      },
      // Better Auth redirects users here to sign in and grant consent.
      loginPage: "/sign-in",
      consentPage: "/consent",
      // CIMD is preferred; these options retain open DCR only for older clients
      // that have no CIMD support. "infer" accepts native localhost callbacks.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
    }),
    cimd({
      // Worker-safe fetch wrapper refuses insecure URLs and all redirects.
      fetchClientMetadataResource,
      // Workers cannot pin a resolved IP, so permit CIMD only from the two
      // first-party client origins. DCR remains available as the fallback.
      isMetadataDocumentUrlAllowed: isAllowedCimdDocument,
      // Advertise the MCP 2026-07-28 CIMD profile to OAuth clients.
      metadataProfile: "mcp-2026-07-28",
    }),
  ];
}

function personalCompanySlug(name: string, userId: string): string {
  const namePart = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  const userPart = userId.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `${namePart || "personal"}-${userPart}`;
}

export function createAuth(bindings: AuthBindings, baseURL: string) {
  const auth = betterAuth({
    // D1 keeps identities, sessions, OAuth clients/tokens, and companies apart
    // from the business data that moves to Neon in later steps.
    database: bindings.AUTH_DB,
    // The Worker's public origin is also Better Auth's OAuth issuer origin.
    baseURL,
    // Supplied as a Worker secret in production and .dev.vars locally.
    secret: bindings.BETTER_AUTH_SECRET,
    // Avoid the JWT plugin's generic /token route; MCP owns /oauth2/token.
    disabledPaths: ["/token"],
    // This step uses email/password for the hosted sign-in and consent pages.
    // Email verification is required before accepting a company invitation.
    emailAndPassword: {
      enabled: true,
      // No SMTP is configured in this bootcamp, so requiring verification would
      // skip auto sign-in and leave /organization/list at 401 (no session).
      // Company invitations still require a verified email below.
      requireEmailVerification: false,
      sendVerificationEmail: async ({ user, token, url }: { user: { email: string }; token: string; url: string }) => {
        console.log(
          `[Email Verification] ${user.email}\nVerify URL: ${url}\nToken: ${token}`
        );
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const organization = await auth.api.createOrganization({
              body: {
                name: `${user.name || "My"} personal company`,
                slug: personalCompanySlug(user.name || "personal", user.id),
                userId: user.id,
              },
            });
            // New organizations are created after the migration that seeds
            // existing tenants, so provision the default shared route here.
            await bindings.AUTH_DB.prepare(
              "INSERT OR IGNORE INTO tenants (org_id, tier, database_binding_name) VALUES (?1, 'shared', 'HYPERDRIVE_SHARED')",
            ).bind(organization.id).run();
          },
        },
      },
    },
    plugins: createPlugins(new URL("/mcp", baseURL).href),
  });

  return auth;
}
