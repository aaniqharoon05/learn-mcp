import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant.ts";
import { getUserState, WRITE_LIMIT, type RateLimitResult } from "./user-state.ts";

export type RateLimitDenial = {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
  _meta: { cacheScope: "private" };
};

export function rateLimitDenial(result: RateLimitResult): RateLimitDenial {
  const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
  const retryAt = new Date(Date.now() + result.retryAfterMs).toISOString();
  return {
    isError: true,
    content: [{
      type: "text",
      text: `Rate limit reached: at most ${WRITE_LIMIT} write-tool calls per minute for your account. Try again in ${seconds} second(s) (at about ${retryAt}); retrying sooner will not work. Read-only tools are still available.`,
    }],
    _meta: { cacheScope: "private" },
  };
}

/**
 * Consume one write token in the signed-in user's UserState object. Call this
 * first in every non-readOnly tool; read-only tools must not call it.
 */
export async function checkWriteRateLimit(
  actor: Pick<TenantContext, "orgId" | "userId">,
): Promise<RateLimitDenial | null> {
  const result = await getUserState(env.USER_STATE, actor).checkAndConsumeWrite();
  return result.allowed ? null : rateLimitDenial(result);
}
