import { Client, StreamableHTTPClientTransport, type AuthInfo } from "@modelcontextprotocol/client";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { CreateOrderInput, CreateOrderOutput } from "../src/business-tools.ts";
import { registerDraftTools } from "../src/draft-tools.ts";
import { rateLimitDenial } from "../src/rate-limit.ts";
import type { TenantContext } from "../src/tenant.ts";
import { getUserState, WRITE_LIMIT, type DraftItem } from "../src/user-state.ts";

const customerId = "11111111-1111-4111-8111-111111111111";
const productId = "22222222-2222-4222-8222-222222222222";

function actorFor(orgId: string, userId: string): TenantContext {
  return {
    userId, orgId, role: "admin", tier: "shared",
    databaseBindingName: "HYPERDRIVE_SHARED", requestId: `request-${orgId}-${userId}`,
  };
}

function authInfoFor(tenant: TenantContext): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["mcp"],
    resource: new URL("http://localhost/mcp"),
    extra: { tenant },
  };
}

async function connectedToolClient(actor: TenantContext) {
  const saveOrder = vi.fn(async (_actor: TenantContext, _input: CreateOrderInput): Promise<CreateOrderOutput> =>
    ({ orderId: "SO-rate-test", itemCount: 1, total: "10.00" }));
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-step-12", version: "1.0.0" });
    registerDraftTools(server, () => actor, saveOrder);
    return server;
  });
  const client = new Client({ name: "rate-limit-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(actor) }),
  });
  await client.connect(transport);
  return { client, saveOrder };
}

describe("per-user write rate limit", () => {
  it("allows exactly 20 simultaneous writes and tells the 21st caller when to retry", async () => {
    const actor = actorFor("company-a", "limit-user-concurrent");
    const stub = getUserState(env.USER_STATE, actor);
    const results = await Promise.all(
      Array.from({ length: WRITE_LIMIT }, () => stub.checkAndConsumeWrite()),
    );
    expect(results.every((result) => result.allowed)).toBe(true);
    expect(new Set(results.map((result) => result.remaining)).size).toBe(WRITE_LIMIT);

    const denied = await stub.checkAndConsumeWrite();
    expect(denied).toMatchObject({ allowed: false, remaining: 0 });
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    const text = rateLimitDenial(denied).content[0].text;
    expect(text).toContain(`${WRITE_LIMIT} write-tool calls per minute`);
    expect(text).toContain("Try again in");
    expect(text).toContain("retrying sooner will not work");
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("blocks write tools after 20 calls, leaves read tools available and does not affect other companies", async () => {
    const actor = actorFor("company-a", "limit-user-tools");
    const { client, saveOrder } = await connectedToolClient(actor);
    for (let i = 0; i < WRITE_LIMIT; i++) {
      const result = await client.callTool({
        name: "add_to_draft", arguments: { customerId, productId, quantity: 1 },
      });
      expect(result.isError, `call ${i + 1}`).toBeFalsy();
    }

    const blocked = await client.callTool({
      name: "add_to_draft", arguments: { customerId, productId, quantity: 1 },
    });
    expect(blocked.isError).toBe(true);
    expect(JSON.stringify(blocked.content)).toContain("Try again in");
    expect(blocked._meta).toMatchObject({ cacheScope: "private" });

    // A read tool is not rate limited, and submit_draft is denied before saving.
    const viewed = await client.callTool({ name: "view_draft", arguments: {} });
    expect(viewed.isError).toBeFalsy();
    expect((viewed.structuredContent as { itemCount: number }).itemCount).toBe(WRITE_LIMIT);
    const submit = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(submit.isError).toBe(true);
    expect(saveOrder).not.toHaveBeenCalled();

    // Same user ID in another company has its own counter and draft.
    const { client: otherClient } = await connectedToolClient(actorFor("company-b", "limit-user-tools"));
    const other = await otherClient.callTool({
      name: "add_to_draft", arguments: { customerId, productId, quantity: 1 },
    });
    expect(other.isError).toBeFalsy();
    expect((other.structuredContent as { itemCount: number }).itemCount).toBe(1);
    await client.close();
    await otherClient.close();
  });

  it("allows exactly 20 writes when 25 tool calls arrive truly simultaneously", async () => {
    const actor = actorFor("company-a", "limit-user-parallel-tools");
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "stockroom-step-12", version: "1.0.0" });
      registerDraftTools(server, () => actor);
      return server;
    });
    const client = new Client({ name: "rate-limit-parallel-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(actor) }),
    });
    await client.connect(transport);

    // One Promise.all sends all 25 tool calls at once, with no refill between them.
    const results = await Promise.all(
      Array.from({ length: WRITE_LIMIT + 5 }, () => {
        const item: DraftItem = { customerId, productId, quantity: 1 };
        return client.callTool({ name: "add_to_draft", arguments: item }) as Promise<{
          isError?: boolean; content: Array<{ type: string; text: string }>;
        }>;
      }),
    );
    const allowed = results.filter((result) => !result.isError);
    const denied = results.filter((result) => result.isError);
    expect(allowed, JSON.stringify(results[0])).toHaveLength(WRITE_LIMIT);
    expect(denied).toHaveLength(5);
    expect(denied.every((result) => JSON.stringify(result.content).includes("Try again in"))).toBe(true);
    expect((await getUserState(env.USER_STATE, actor).getDraft())?.items).toHaveLength(WRITE_LIMIT);
    await client.close();
  });

  it("refills the window once it elapses", async () => {
    const stub = getUserState(env.USER_STATE, actorFor("company-a", "limit-user-refill"));
    expect((await stub.checkAndConsumeWrite(1, 30)).allowed).toBe(true);
    expect((await stub.checkAndConsumeWrite(1, 30)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await stub.checkAndConsumeWrite(1, 30)).allowed).toBe(true);
  });
});
