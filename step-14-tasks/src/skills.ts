import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { SkillsExtension, skillEntry, type Skill, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReviewSkill from "../skills/monthly-sales-review/SKILL.md?raw";
import {
  companyPlaybookPath,
  companyPlaybookUri,
  loadCompanyPlaybook,
  renderCompanyPlaybook,
  settingsDigest,
  type CompanyPlaybookSettings,
} from "./playbook.ts";
import type { TenantContext } from "./tenant.ts";

// Versioned folder next to the tools it orchestrates. A Worker has no
// filesystem at runtime, so the skill text is imported the same way as the
// widget HTML in widgets.ts.
export const SHARED_SKILL_PATH = "monthly-sales-review";
export const SHARED_SKILL_URI = `skill://${SHARED_SKILL_PATH}/SKILL.md`;

function canonicalUri(uri: string): string | undefined {
  try {
    return new URL(uri).href;
  } catch {
    return undefined;
  }
}

function tenantFromContext(ctx: ServerContext): TenantContext {
  const actor = ctx.http?.authInfo?.extra?.tenant;
  if (!actor || typeof actor !== "object") {
    throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Authenticated user context is missing.");
  }
  return actor as TenantContext;
}

const SHARED_SKILL_KEY = canonicalUri(SHARED_SKILL_URI)!;

let sharedEntryPromise: Promise<Skill> | undefined;
function getSharedEntry(): Promise<Skill> {
  // The SDK computes SHA-256 digests, byte sizes and frontmatter from the
  // exact bytes we serve through resources/read.
  sharedEntryPromise ??= skillEntry(SHARED_SKILL_PATH, { "SKILL.md": monthlySalesReviewSkill });
  return sharedEntryPromise;
}

export type PlaybookLoader = typeof loadCompanyPlaybook;

/**
 * The extension owns skills/list, skills/get, resources/read, capability
 * declaration and entry validation. We own the catalog: who may see which
 * skills, which files may be read, and the cache scope.
 */
export function createStockroomSkills(loadPlaybook: PlaybookLoader = loadCompanyPlaybook): SkillsExtension {
  async function playbookFor(actor: TenantContext): Promise<{ entry: Skill; text: string }> {
    const settings: CompanyPlaybookSettings = await loadPlaybook(actor);
    const text = renderCompanyPlaybook(settings, await settingsDigest(settings));
    const entry = await skillEntry(await companyPlaybookPath(actor.orgId), { "SKILL.md": text });
    return { entry, text };
  }

  // An allowlist of exact URIs derived from the verified company, so a client
  // cannot walk the skill:// namespace or request another company's playbook.
  const source: SkillSource = {
    async list(_params, ctx) {
      const actor = tenantFromContext(ctx);
      const playbook = await playbookFor(actor);
      return { skills: [await getSharedEntry(), playbook.entry] };
    },
    async get(uri, ctx) {
      const actor = tenantFromContext(ctx);
      const key = canonicalUri(uri);
      if (key === SHARED_SKILL_KEY) return await getSharedEntry();
      if (key === canonicalUri(await companyPlaybookUri(actor.orgId))) {
        return (await playbookFor(actor)).entry;
      }
      return undefined;
    },
    async read(uri, ctx) {
      const actor = tenantFromContext(ctx);
      const key = canonicalUri(uri);
      if (key === SHARED_SKILL_KEY) {
        return { text: monthlySalesReviewSkill, mimeType: "text/markdown" } satisfies SkillReadResult;
      }
      if (key === canonicalUri(await companyPlaybookUri(actor.orgId))) {
        return { text: (await playbookFor(actor)).text, mimeType: "text/markdown" } satisfies SkillReadResult;
      }
      return undefined;
    },
  };

  return new SkillsExtension({
    source,
    // Every catalog and file read depends on the caller; never cache as public,
    // and ttlMs 0 avoids stale digests after a settings edit.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
