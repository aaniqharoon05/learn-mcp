import { Client, StreamableHTTPClientTransport, type AuthInfo } from "@modelcontextprotocol/client";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { CreateOrderInput, CreateOrderOutput } from "../src/business-tools.ts";
import { registerDraftTools } from "../src/draft-tools.ts";
import { getUserState, UserState } from "../src/user-state.ts";
import type { TenantContext } from "../src/tenant.ts";

const companyA: TenantContext = {
  userId: "user-shared", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const companyB: TenantContext = {
  userId: "user-shared", orgId: "company-b", role: "admin", tier: "enterprise",
  databaseBindingName: "HYPERDRIVE_ENTERPRISE", requestId: "request-b",
};

const customerId = "11111111-1111-4111-8111-111111111111";
const productA = "22222222-2222-4222-8222-222222222222";
const productB = "33333333-3333-4333-8333-333333333333";

function authInfoFor(tenant: TenantContext): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["mcp"],
    resource: new URL("http://localhost/mcp"),
    extra: { tenant },
  };
}

async function connectedToolClient(
  actor: TenantContext,
  saveOrder = vi.fn(async (_actor: TenantContext, _input: CreateOrderInput): Promise<CreateOrderOutput> =>
    ({ orderId: "SO-test-order", itemCount: _input.items.length, total: "42.00" })),
) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-step-11", version: "1.0.0" });
    registerDraftTools(server, () => actor, saveOrder);
    return server;
  });
  const client = new Client({ name: "draft-tools-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(actor) }),
  });
  await client.connect(transport);
  return { client, saveOrder };
}

describe("draft order tools", () => {
  it("builds a draft over calls and submits it only after validation, then clears the draft", async () => {
    const { client, saveOrder } = await connectedToolClient(companyA);

    const first = await client.callTool({
      name: "add_to_draft", arguments: { customerId, productId: productA, quantity: 2 },
    });
    expect(first.isError).toBeFalsy();
    expect((first.structuredContent as { itemCount: number }).itemCount).toBe(1);

    const second = await client.callTool({
      name: "add_to_draft", arguments: { customerId, productId: productB, quantity: 3 },
    });
    const draft = second.structuredContent as { draftId: string; customerId: string; items: unknown[] };
    expect(draft.items).toHaveLength(2);
    expect(draft.customerId).toBe(customerId);

    const viewed = await client.callTool({ name: "view_draft", arguments: {} });
    expect((viewed.structuredContent as { itemCount: number }).itemCount).toBe(2);
    expect(saveOrder).not.toHaveBeenCalled();

    const submitted = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(submitted.isError).toBeFalsy();
    expect(submitted.structuredContent).toMatchObject({ orderId: "SO-test-order", itemCount: 2, draftCleared: true });
    expect(saveOrder).toHaveBeenCalledWith(companyA, {
      customerId,
      items: [{ productId: productA, quantity: 2 }, { productId: productB, quantity: 3 }],
    });

    const after = await client.callTool({ name: "view_draft", arguments: {} });
    expect((after.structuredContent as { items: unknown[] }).items).toEqual([]);
    await client.close();
  });

  it("keeps the draft if the Neon write fails and does not create a duplicate on retry", async () => {
    const saveOrder = vi.fn(async (_actor: TenantContext, _input: CreateOrderInput): Promise<CreateOrderOutput> =>
      ({ orderId: "SO-retry-safe", itemCount: 1, total: "12.00" }));
    const { client } = await connectedToolClient(companyA, saveOrder);
    await client.callTool({ name: "add_to_draft", arguments: { customerId, productId: productA, quantity: 1 } });

    // Simulate the order being saved but the clear call failing before it replies.
    const clearSpy = vi.spyOn(UserState.prototype, "clearDraftIfUnchanged")
      .mockImplementationOnce(() => { throw new Error("clear failed after save"); });
    const failed = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(failed.isError).toBe(true);
    expect(saveOrder).toHaveBeenCalledTimes(1);
    expect((await client.callTool({ name: "view_draft", arguments: {} })).structuredContent)
      .toMatchObject({ itemCount: 1 });
    clearSpy.mockRestore();

    const retry = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(retry.isError).toBeFalsy();
    expect(retry.structuredContent).toMatchObject({ orderId: "SO-retry-safe", draftCleared: true });
    expect(saveOrder).toHaveBeenCalledTimes(1);
    expect((await client.callTool({ name: "view_draft", arguments: {} })).structuredContent)
      .toMatchObject({ itemCount: 0 });
    await client.close();
  });

  it("validates the draft before calling Neon and keeps it if invalid", async () => {
    const saveOrder = vi.fn(async (_actor: TenantContext, _input: CreateOrderInput): Promise<CreateOrderOutput> =>
      ({ orderId: "SO-should-not-happen", itemCount: 51, total: "0.00" }));
    const { client } = await connectedToolClient(companyA, saveOrder);
    await client.callTool({ name: "add_to_draft", arguments: { customerId, productId: productA, quantity: 1 } });

    // Seed an oversized draft to exercise submit_draft's validation directly.
    const stub = getUserState(env.USER_STATE, companyA);
    await runInDurableObject(stub, (_instance, state) => {
      const items = Array.from({ length: 51 }, () => ({ customerId, productId: productA, quantity: 1 }));
      state.storage.sql.exec("UPDATE draft SET items = ?", JSON.stringify(items));
    });

    const submitted = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(submitted.isError, JSON.stringify(submitted)).toBe(true);
    expect(JSON.stringify(submitted.content)).toContain("50");
    expect(saveOrder).not.toHaveBeenCalled();
    const viewed = await client.callTool({ name: "view_draft", arguments: {} });
    expect(viewed.structuredContent, JSON.stringify(viewed)).toMatchObject({ itemCount: 51 });

    const cleared = await client.callTool({ name: "clear_draft", arguments: {} });
    expect(cleared.structuredContent).toMatchObject({ cleared: true });
    expect((await client.callTool({ name: "view_draft", arguments: {} })).structuredContent)
      .toMatchObject({ itemCount: 0 });
    await client.close();
  });

  it("sets the right annotations and isolates drafts between companies", async () => {
    const { client } = await connectedToolClient(companyA);
    const tools = (await client.listTools()).tools;
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("add_to_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(byName.get("view_draft")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("clear_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(byName.get("submit_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });

    await client.callTool({ name: "add_to_draft", arguments: { customerId, productId: productA, quantity: 1 } });
    const { client: clientB } = await connectedToolClient(companyB);
    expect((await clientB.callTool({ name: "view_draft", arguments: {} })).structuredContent)
      .toMatchObject({ itemCount: 0 });
    await client.close();
    await clientB.close();
  });
});
