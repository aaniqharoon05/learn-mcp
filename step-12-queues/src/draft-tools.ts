import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  createOrderInput,
  createOrderOutput,
  createOrderRecord,
  type CreateOrderInput,
  type CreateOrderOutput,
} from "./business-tools.ts";
import { checkWriteRateLimit } from "./rate-limit.ts";
import type { TenantContext } from "./tenant.ts";
import { draftItemSchema, getUserState, type DraftOrder } from "./user-state.ts";

const emptyObject = z.object({}).strict();
const draftOutput = z.object({
  draftId: z.string().nullable(),
  customerId: z.string().nullable(),
  items: z.array(draftItemSchema),
  itemCount: z.number().int(),
  updatedAtMs: z.number().int().nullable(),
});
const clearDraftOutput = z.object({ cleared: z.boolean(), message: z.string() });
const submitDraftOutput = createOrderOutput.extend({ draftCleared: z.boolean() });

function formatDraft(draft: DraftOrder | null): z.infer<typeof draftOutput> {
  return draftOutput.parse({
    draftId: draft?.draftId ?? null,
    customerId: draft?.customerId ?? null,
    items: draft?.items ?? [],
    itemCount: draft?.items.length ?? 0,
    updatedAtMs: draft?.updatedAtMs ?? null,
  });
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/**
 * Multi-call order flow backed by one UserState Durable Object per signed-in
 * user. The company and user come only from the verified tenant context.
 */
export function registerDraftTools(
  server: McpServer,
  getActor: (extra: { http?: { authInfo?: AuthInfo } }) => TenantContext,
  saveOrder: (actor: TenantContext, input: CreateOrderInput) => Promise<CreateOrderOutput> = createOrderRecord,
) {
  server.registerTool(
    "add_to_draft",
    {
      description: "Add one product line (customer UUID, product UUID and quantity 1–10000) to your personal draft order. Call repeatedly to build an order over several messages, then view_draft to review and submit_draft to save it to Neon. Do not use when you already have all lines and want to create the order in one call; use create_order for that.",
      inputSchema: draftItemSchema,
      outputSchema: draftOutput,
      annotations: { title: "Add Item to Draft Order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      const state = getUserState(env.USER_STATE, actor);
      try {
        const draft = await state.addToDraft(input);
        const output = formatDraft(draft);
        return {
          content: [{ type: "text", text: `Added to draft: ${output.itemCount} item(s) for customer ${output.customerId}. Review with view_draft, then submit_draft when ready.` }],
          structuredContent: output,
        };
      } catch (error) {
        return toolError(`${error instanceof Error ? error.message : "Could not update the draft."} Your existing draft is unchanged.`);
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      description: "Show your personal draft order (customer, product IDs, quantities and when it was last changed). Use before submit_draft to confirm what is in the draft; returns an empty items list when no draft exists.",
      inputSchema: emptyObject,
      outputSchema: draftOutput,
      annotations: { title: "View Draft Order", readOnlyHint: true },
    },
    async (_input, extra) => {
      const state = getUserState(env.USER_STATE, getActor(extra));
      const output = formatDraft(await state.getDraft());
      return {
        content: [{ type: "text", text: output.itemCount === 0 ? "There is no draft order. Use add_to_draft to start one." : `Draft ${output.draftId}: ${output.itemCount} item(s) for customer ${output.customerId}.` }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      description: "Discard your personal draft order. Use when the user cancels or wants to start a different order. This does not delete any order already saved in Neon.",
      inputSchema: emptyObject,
      outputSchema: clearDraftOutput,
      annotations: { title: "Clear Draft Order", readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (_input, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      const state = getUserState(env.USER_STATE, actor);
      await state.clearDraft();
      const output = clearDraftOutput.parse({ cleared: true, message: "Draft cleared." });
      return { content: [{ type: "text", text: output.message }], structuredContent: output };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      description: "Validate your personal draft order, save it as a real order in Neon using create_order's prices and tenant checks, and clear the draft only after the order is saved. Use after view_draft confirms the lines. Reviewing or re-submitting after a partial failure will not create a duplicate order.",
      inputSchema: emptyObject,
      outputSchema: submitDraftOutput,
      annotations: { title: "Submit Draft Order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (_input, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      const state = getUserState(env.USER_STATE, actor);
      const draft = await state.getDraft();
      if (!draft) {
        return toolError("There is no draft order to submit. Use add_to_draft to build one first, or view_draft to inspect it.");
      }

      // If the Neon write succeeded but clearing the draft failed, a retry must
      // return the saved order instead of creating it twice.
      const saved = await state.getSubmittedOrder(draft.draftId);
      if (saved) {
        await state.clearDraftIfUnchanged(draft.draftId);
        const output = submitDraftOutput.parse({ ...saved, draftCleared: true });
        return {
          content: [{ type: "text", text: `Order ${output.orderId} was already saved (${output.itemCount} item(s), total ${output.total}); draft cleared.` }],
          structuredContent: output,
        };
      }

      const validation = createOrderInput.safeParse({
        customerId: draft.customerId,
        items: draft.items.map(({ productId, quantity }) => ({ productId, quantity })),
      });
      if (!validation.success) {
        const reasons = validation.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
        return toolError(`This draft cannot be submitted as an order: ${reasons}. Use clear_draft and add_to_draft to fix it.`);
      }

      try {
        const order = await saveOrder(actor, validation.data);
        // Record before clearing: a failure in clearDraftIfUnchanged then leaves
        // a safe, idempotent retry rather than a duplicate order.
        await state.recordSubmittedOrder(draft.draftId, order);
        await state.clearDraftIfUnchanged(draft.draftId);
        const output = submitDraftOutput.parse({ ...order, draftCleared: true });
        return {
          content: [{ type: "text", text: `Order ${output.orderId} created (${output.itemCount} item(s), total ${output.total}).` }],
          structuredContent: output,
        };
      } catch (error) {
        return toolError(`The draft was not submitted and is still saved: ${error instanceof Error ? error.message : "Unknown database error."}. Check the customer and product IDs, then retry submit_draft.`);
      }
    },
  );
}
