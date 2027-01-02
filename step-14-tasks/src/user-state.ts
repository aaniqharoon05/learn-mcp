import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { tenantObjectName, type TenantContext } from "./tenant.ts";

export const draftItemSchema = z.object({
  customerId: z.string().uuid(),
  productId: z.string().uuid(),
  quantity: z.number().int().min(1).max(10000),
}).strict();

export type DraftItem = z.infer<typeof draftItemSchema>;

export type DraftOrder = Readonly<{
  draftId: string;
  customerId: string;
  items: readonly DraftItem[];
  updatedAtMs: number;
}>;

export const MAX_DRAFT_ITEMS = 50;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

export type SubmittedOrder = Readonly<{
  orderId: string;
  itemCount: number;
  total: string;
}>;

export type RateLimitResult = Readonly<{
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}>;

type DraftRow = {
  draft_id: string;
  customer_id: string;
  items: string;
  updated_at_ms: number;
};

/**
 * Small, strongly consistent state for one signed-in user inside one company.
 * Its name (org:<orgId>:user:<userId>) is its only identity: callers never pass
 * a company or user ID, so no tool input can address another user's object.
 */
export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Each object gets its own SQLite database, colocated with its compute.
    // Drafts and counters live here, never in class fields that vanish on eviction.
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS draft (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      draft_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      items TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS rate_limit (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      window_start_ms INTEGER NOT NULL,
      count INTEGER NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS submitted_order (
      draft_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      total TEXT NOT NULL
    )`);
  }

  /** The verified name this object was addressed by, for diagnostics and isolation tests. */
  getObjectName(): string | null {
    return this.ctx.id.name ?? null;
  }

  /** When the pending cleanup alarm will wake this object, if one is set. */
  async getDraftAlarm(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }

  async addToDraft(input: DraftItem): Promise<DraftOrder> {
    const item = draftItemSchema.parse(input);
    const sql = this.ctx.storage.sql;
    const existing = sql.exec<DraftRow>(
      "SELECT draft_id, customer_id, items, updated_at_ms FROM draft WHERE id = 1",
    ).toArray()[0] ?? null;
    if (existing && existing.customer_id !== item.customerId) {
      throw new Error("This draft is for a different customer. Review or clear the draft before changing customer.");
    }
    const items = existing ? [...(JSON.parse(existing.items) as DraftItem[]), item] : [item];
    if (items.length > MAX_DRAFT_ITEMS) {
      throw new Error(`A draft can hold at most ${MAX_DRAFT_ITEMS} items. Submit or clear this draft first.`);
    }
    const draftId = existing?.draft_id ?? crypto.randomUUID();
    const updatedAtMs = Date.now();
    sql.exec(
      `INSERT INTO draft (id, draft_id, customer_id, items, updated_at_ms)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET items = excluded.items, updated_at_ms = excluded.updated_at_ms`,
      draftId, item.customerId, JSON.stringify(items), updatedAtMs,
    );
    // 24 hours after the last edit, wake this object to expire the draft if it
    // was never submitted. setAlarm overrides any earlier deadline.
    await this.ctx.storage.setAlarm(updatedAtMs + DRAFT_TTL_MS);
    return { draftId, customerId: item.customerId, items, updatedAtMs };
  }

  getDraft(): DraftOrder | null {
    const row = this.ctx.storage.sql.exec<DraftRow>(
      "SELECT draft_id, customer_id, items, updated_at_ms FROM draft WHERE id = 1",
    ).toArray()[0] ?? null;
    if (!row) return null;
    return {
      draftId: row.draft_id,
      customerId: row.customer_id,
      items: JSON.parse(row.items) as DraftItem[],
      updatedAtMs: row.updated_at_ms,
    };
  }

  async clearDraft(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM draft WHERE id = 1");
    await this.ctx.storage.deleteAlarm();
  }

  /** Clears only if the draft has not changed since submission began. */
  async clearDraftIfUnchanged(draftId: string): Promise<boolean> {
    const cursor = this.ctx.storage.sql.exec("DELETE FROM draft WHERE id = 1 AND draft_id = ?", draftId);
    if (cursor.rowsWritten === 0) return false;
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /** Wakes the object at its deadline and clears a draft untouched for 24 hours. */
  async alarm(): Promise<void> {
    const row = this.ctx.storage.sql.exec<{ updated_at_ms: number }>(
      "SELECT updated_at_ms FROM draft WHERE id = 1",
    ).toArray()[0] ?? null;
    if (!row) return;

    const expiresAtMs = row.updated_at_ms + DRAFT_TTL_MS;
    if (Date.now() >= expiresAtMs) {
      await this.clearDraft();
      return;
    }
    // The draft was edited since the alarm was scheduled; wait for the new deadline.
    await this.ctx.storage.setAlarm(expiresAtMs);
  }

  /** Remembers a saved order for one draft so a retry cannot create it twice. */
  recordSubmittedOrder(draftId: string, order: SubmittedOrder): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO submitted_order (draft_id, order_id, item_count, total) VALUES (?, ?, ?, ?)",
      draftId, order.orderId, order.itemCount, order.total,
    );
  }

  getSubmittedOrder(draftId: string): SubmittedOrder | null {
    const row = this.ctx.storage.sql.exec<{
      order_id: string; item_count: number; total: string;
    }>("SELECT order_id, item_count, total FROM submitted_order WHERE draft_id = ?", draftId).toArray()[0] ?? null;
    return row ? { orderId: row.order_id, itemCount: row.item_count, total: row.total } : null;
  }

  /**
   * Checks and consumes one write within the object's single-threaded turn, so
   * simultaneous calls cannot both read a stale count.
   */
  checkAndConsumeWrite(limit = WRITE_LIMIT, windowMs = WRITE_WINDOW_MS, nowMs = Date.now()): RateLimitResult {
    const now = nowMs;
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ window_start_ms: number; count: number }>(
      "SELECT window_start_ms, count FROM rate_limit WHERE id = 1",
    ).toArray()[0] ?? null;
    let windowStart = row?.window_start_ms ?? now;
    let count = row?.count ?? 0;
    if (!row || now - windowStart >= windowMs) {
      windowStart = now;
      count = 0;
    }
    if (count >= limit) {
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, windowStart + windowMs - now) };
    }
    count += 1;
    sql.exec(
      `INSERT INTO rate_limit (id, window_start_ms, count) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET window_start_ms = excluded.window_start_ms, count = excluded.count`,
      windowStart, count,
    );
    return { allowed: true, remaining: limit - count, retryAfterMs: 0 };
  }
}

/**
 * Address the signed-in user's object from the verified tenant context, never
 * from tool input. The step 7 helper produces org:<orgId>:user:<userId>.
 */
export function getUserState(
  namespace: DurableObjectNamespace<UserState>,
  actor: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  return namespace.getByName(tenantObjectName(actor));
}
