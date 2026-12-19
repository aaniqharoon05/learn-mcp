import {
  requireMcpAuth,
} from "@better-auth/mcp";
import {
  McpServer,
  type AuthInfo,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, type AuthBindings } from "./auth.ts";
import { adminDenial, tenantNoteKey, tenantNotePrefix, type RequestActor } from "./tenant.ts";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages.ts";

const noteIdSchema = z
  .string({ error: "The note ID must be a UUID string." })
  .uuid({ error: "The note ID must be a valid UUID. Use list_notes to find a note ID." })
  .describe("The UUID of the note. Get IDs from list_notes.");

const listNotesInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, { error: "Search text cannot be empty. Omit query to list all notes." })
    .max(100, { error: "Search text must be 100 characters or fewer." })
    .optional()
    .describe("Optional text to find in note titles and bodies."),
  sort: z
    .enum(["newest", "oldest"], {
      error: "sort must be either 'newest' or 'oldest'.",
    })
    .default("newest")
    .describe("Order notes by creation time; defaults to newest first."),
  limit: z
    .number({ error: "limit must be a number from 1 to 100." })
    .int({ error: "limit must be a whole number from 1 to 100." })
    .min(1, { error: "limit must be at least 1." })
    .max(100, { error: "limit cannot exceed 100." })
    .default(20)
    .describe("Maximum notes to return, from 1 to 100; defaults to 20."),
});

const getNoteInputSchema = z.object({ id: noteIdSchema });

const createNoteInputSchema = z.object({
  title: z
    .string({ error: "title must be text." })
    .trim()
    .min(1, { error: "title cannot be empty." })
    .max(120, { error: "title must be 120 characters or fewer." })
    .describe("A short title for the note, from 1 to 120 characters."),
  body: z
    .string({ error: "body must be text." })
    .trim()
    .min(1, { error: "body cannot be empty." })
    .max(5000, { error: "body must be 5,000 characters or fewer." })
    .describe("The note text, from 1 to 5,000 characters."),
});

const deleteNoteInputSchema = z.object({ id: noteIdSchema });

const noteSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
type Note = z.infer<typeof noteSchema>;
const listNotesOutputSchema = z.object({
  notes: z.array(noteSchema),
  count: z.number().int(),
});
const deleteNoteOutputSchema = z.object({
  id: noteIdSchema,
  deleted: z.literal(true),
});
const companyMembersOutputSchema = z.object({
  members: z.array(
    z.object({ userId: z.string(), name: z.string(), email: z.string(), role: z.string() }),
  ),
  count: z.number().int(),
});

async function readStoredNote(actor: RequestActor, id: string): Promise<Note | null> {
  const value = await env.NOTES.get(tenantNoteKey(actor, id));
  if (!value) return null;
  try {
    return noteSchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
}

export function createServer(): McpServer {
  const server = new McpServer({
    name: "stockroom-step-04",
    version: "1.0.0",
  });

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async (extra) => {
        const actor = requestActor(extra);
        const prefix = tenantNotePrefix(actor);
        const listed = await env.NOTES.list({ prefix, limit: 1000 });
        const resources = await Promise.all(
          listed.keys.map(async ({ name }) => {
            const id = name.slice(prefix.length);
            const note = await readStoredNote(actor, id);
            if (!note) return null;
            return {
              uri: `note://${note.id}`,
              name: note.title,
              title: note.title,
              description: note.body.slice(0, 160),
              mimeType: "text/plain",
            };
          }),
        );
        return { resources: resources.filter((resource) => resource !== null) };
      },
    }),
    {
      title: "Stockroom Notes",
      description: "Read a saved note by its UUID.",
      mimeType: "text/plain",
    },
    async (uri, { id }, extra) => {
      const actor = requestActor(extra);
      const parsed = noteIdSchema.safeParse(String(id));
      if (!parsed.success) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "The note URI must contain a valid note UUID.",
        );
      }
      const note = await readStoredNote(actor, parsed.data);
      if (!note) throw new ResourceNotFoundError(uri.href);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.body}`,
          },
        ],
      };
    },
  );
  server.registerTool(
    "list_notes",
    {
      description:
        "List saved notes, optionally matching text in their titles or bodies. Use when someone asks to see, browse, or find their notes. Returns at most the requested number, newest first by default.",
      inputSchema: listNotesInputSchema,
      outputSchema: listNotesOutputSchema,
      annotations: { title: "List Notes", readOnlyHint: true },
    },
    async ({ query, sort, limit }, extra) => {
      const actor = requestActor(extra);
      const listed = await env.NOTES.list({ prefix: tenantNotePrefix(actor), limit: 1000 });
      const notes = (
        await Promise.all(
          listed.keys.map(async ({ name }) => {
            const value = await env.NOTES.get(name);
            if (!value) return null;
            try {
              return noteSchema.parse(JSON.parse(value));
            } catch {
              return null;
            }
          }),
        )
      ).filter((note): note is Note => note !== null);
      const normalizedQuery = query?.toLocaleLowerCase();
      const matching = notes
        .filter(
          (note) =>
            !normalizedQuery ||
            note.title.toLocaleLowerCase().includes(normalizedQuery) ||
            note.body.toLocaleLowerCase().includes(normalizedQuery),
        )
        .sort((a, b) =>
          sort === "newest"
            ? b.createdAt.localeCompare(a.createdAt)
            : a.createdAt.localeCompare(b.createdAt),
        )
        .slice(0, limit);
      const result = listNotesOutputSchema.parse({
        notes: matching,
        count: matching.length,
      });
      return {
        content: [
          {
            type: "text",
            text: result.count
              ? `Found ${result.count} note${result.count === 1 ? "" : "s"}.\n\n${result.notes
                  .map((note) => `${note.title} (${note.id})\n${note.body}`)
                  .join("\n\n")}`
              : "No notes found.",
          },
        ],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Get one saved note by its UUID. Use when someone asks to read or inspect a specific note; use list_notes to find notes when they do not have its ID.",
      inputSchema: getNoteInputSchema,
      outputSchema: noteSchema,
      annotations: { title: "Get Note", readOnlyHint: true },
    },
    async ({ id }, extra) => {
      const actor = requestActor(extra);
      const value = await env.NOTES.get(tenantNoteKey(actor, id));
      if (!value) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note exists with ID ${id}. It may be incorrect or already deleted. Call list_notes to see available notes, then retry with a listed ID.`,
            },
          ],
        };
      }
      const note = noteSchema.parse(JSON.parse(value));
      return {
        content: [{ type: "text", text: `${note.title}\n${note.body}\nID: ${note.id}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Save a new note with a short title and body. Use when someone asks to remember or record information. This creates a separate note and returns its ID for later retrieval or deletion.",
      inputSchema: createNoteInputSchema,
      outputSchema: noteSchema,
    },
    async ({ title, body }, extra) => {
      const actor = requestActor(extra);
      const now = new Date().toISOString();
      const note = noteSchema.parse({
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: now,
        updatedAt: now,
      });
      await env.NOTES.put(tenantNoteKey(actor, note.id), JSON.stringify(note));
      mcpHandler.notify.resourcesChanged();
      return {
        content: [
          { type: "text", text: `Created note “${note.title}” (ID: ${note.id}).` },
        ],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one saved note by its UUID. Use only when someone clearly asks to remove that specific note; use list_notes first if its ID is unknown.",
      inputSchema: deleteNoteInputSchema,
      outputSchema: deleteNoteOutputSchema,
      annotations: { title: "Delete Note", destructiveHint: true },
    },
    async ({ id }, extra) => {
      const actor = requestActor(extra);
      const key = tenantNoteKey(actor, id);
      const existing = await env.NOTES.get(key);
      if (!existing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note exists with ID ${id}. It may be incorrect or already deleted. Call list_notes to see available notes, then retry with a listed ID.`,
            },
          ],
        };
      }
      await env.NOTES.delete(key);
      mcpHandler.notify.resourcesChanged();
      const result = deleteNoteOutputSchema.parse({ id, deleted: true });
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: result,
      };
    },
  );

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
      if (denial) {
        return {
          isError: true,
          content: [{ type: "text", text: denial }],
        };
      }

      const result = await env.AUTH_DB.prepare(
        `SELECT user.id AS userId, user.name AS name, user.email AS email, member.role AS role
         FROM member JOIN user ON user.id = member.userId
         WHERE member.organizationId = ?1 ORDER BY user.name`,
      )
        .bind(actor.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();
      const members = result.results;
      const structured = companyMembersOutputSchema.parse({ members, count: members.length });
      return {
        content: [{ type: "text", text: `${structured.count} company member(s).` }],
        structuredContent: structured,
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description: "Summarize saved notes, optionally focusing on notes matching a keyword.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional keyword to find in note titles and bodies. Notes do not have separate tag fields yet."),
      }),
    },
    async ({ tag }) => {
      const searchInstruction = tag
        ? `Use list_notes with query ${JSON.stringify(tag)} to find notes matching this keyword. Notes do not store separate tag metadata, so this searches titles and bodies.`
        : "Use list_notes without a query to find the saved notes.";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "Summarize the relevant saved Stockroom notes for me.",
                searchInstruction,
                "Use list_notes to find the notes. For each relevant note, read its note://<UUID> resource when resources are available; otherwise use get_note.",
                "Use only the notes returned by the server. Do not create or delete notes. If no notes match, say that clearly. Give a concise summary and identify the note titles that support it.",
              ].join("\n\n"),
            },
          },
        ],
      };
    },
  );
  return server;
}

const mcpHandler = createMcpHandler(createServer);

function authOrigin(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (
    url.hostname === "learn-mcp-step-04.aaniq-mcp.workers.dev" &&
    url.protocol === "https:"
  ) {
    return url.origin;
  }
  if (
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    (url.protocol === "http:" || url.protocol === "https:")
  ) {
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
  fetch(request, workerEnv: AuthBindings & { NOTES: KVNamespace }, ctx) {
    const requestUrl = new URL(request.url);
    const { pathname } = requestUrl;
    const origin = authOrigin(request.url);
    if (!origin) {
      return new Response("This host is not configured for Stockroom authentication.", {
        status: 421,
      });
    }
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
          const orgId =
            typeof organizationClaim === "string"
              ? organizationClaim
              : typeof claims.reference_id === "string"
                ? claims.reference_id
                : "";
          if (!userId || !orgId) {
            console.warn("step04_mcp_auth_context_missing", {
              hasUserId: Boolean(userId),
              hasOrganizationId: Boolean(orgId),
              claimKeys: Object.keys(claims).sort(),
            });
            return new Response("The access token is missing its user or company context.", {
              status: 403,
            });
          }

          const membership = await workerEnv.AUTH_DB.prepare(
            "SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
          )
            .bind(userId, orgId)
            .first<{ role: string }>();
          if (!membership || (membership.role !== "member" && membership.role !== "admin")) {
            console.warn("step04_mcp_auth_membership_rejected", {
              membershipFound: Boolean(membership),
              roleAllowed: membership?.role === "member" || membership?.role === "admin",
            });
            return new Response("You are not a member of the selected company.", { status: 403 });
          }

          const authInfo: AuthInfo = {
            token: authenticatedRequest.headers.get("authorization")!.slice("Bearer ".length),
            clientId: typeof claims.client_id === "string" ? claims.client_id : "",
            scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
            ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
              resource: new URL(origin + "/mcp"),
            extra: {
              actor: {
                userId,
                orgId,
                role: membership.role,
              } satisfies RequestActor,
            },
          };
          return mcpHandler.fetch(authenticatedRequest, { authInfo });
        },
        { resource: new URL("/mcp", origin).href },
      );
      return protectedMcp(request).then((response) => {
        if (response.status === 403) {
          console.warn("step04_mcp_auth_gate_forbidden", {
            method: request.headers.get("mcp-method"),
            hasBearerToken: request.headers.get("authorization")?.startsWith("Bearer ") ?? false,
            authenticateChallenge: response.headers.has("www-authenticate"),
          });
        }
        return response;
      });
    }

    // Better Auth serves sign-in, OAuth endpoints, JWKS, and discovery metadata.
    const auth = createAuth(workerEnv, origin);
    return auth.handler(request);
  },
} satisfies ExportedHandler<AuthBindings & { NOTES: KVNamespace }>;

