import { Client, StreamableHTTPClientTransport, type AuthInfo } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import {
  companyPlaybookUri,
  EMPTY_PLAYBOOK,
  type CompanyPlaybookSettings,
} from "../src/playbook.ts";
import { createStockroomSkills, SHARED_SKILL_URI } from "../src/skills.ts";
import type { TenantContext } from "../src/tenant.ts";

const companyA: TenantContext = {
  userId: "user-a", orgId: "company-a", role: "admin", tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED", requestId: "request-a",
};
const companyB: TenantContext = {
  userId: "user-b", orgId: "company-b", role: "member", tier: "enterprise",
  databaseBindingName: "HYPERDRIVE_ENTERPRISE", requestId: "request-b",
};

function defaultSettings(): Map<string, CompanyPlaybookSettings> {
  return new Map([
    [companyA.orgId, {
      salesTargets: "Q4 revenue 120000 USD",
      productTerms: "Net-30 on approved accounts",
      signoffSteps: "Manager signs discounts over 10%",
    }],
    [companyB.orgId, {
      salesTargets: "Q4 revenue 45000 EUR",
      productTerms: "Prepayment on first order",
      signoffSteps: "Owner signs all returns",
    }],
  ]);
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

async function connectedSkillsClient(
  tenant: TenantContext,
  settings = defaultSettings(),
) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-step-12", version: "1.0.0" });
    createStockroomSkills(async (actor) => settings.get(actor.orgId) ?? { ...EMPTY_PLAYBOOK }).attach(server);
    return server;
  });
  const client = new Client(
    { name: "stockroom-skills-test", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init), { authInfo: authInfoFor(tenant) }),
  });
  await client.connect(transport);
  return { client, skills: new SkillsClient(client) };
}

function digestOf(entry: { resources: unknown }): string {
  const resources = entry.resources;
  if (!Array.isArray(resources)) throw new Error("Expected a file manifest.");
  return String(resources[0]?.digest);
}

function settingsHashOf(entry: { frontmatter: Record<string, unknown> }): unknown {
  return (entry.frontmatter.metadata as Record<string, unknown> | undefined)?.settings_sha256;
}

describe("shared monthly-sales-review skill exposure", () => {
  it("declares the skills extension and serves a complete, privately cached entry", async () => {
    const { client, skills } = await connectedSkillsClient(companyA);
    expect(skills.supported).toBe(true);
    expect(skills.directoryRead).toBe(false);

    const listing = await skills.list();
    expect(listing.cacheScope).toBe("private");
    expect(listing.ttlMs).toBe(0);
    expect(listing.invalid).toEqual([]);
    const shared = listing.skills.find((entry) => entry.uri === SHARED_SKILL_URI);
    expect(shared).toMatchObject({ frontmatter: { name: "monthly-sales-review" } });
    expect(shared!.resources).not.toBe("dynamic");
    await client.close();
  });

  it("answers skills/get for the shared URI and rejects any other skill URI", async () => {
    const { client, skills } = await connectedSkillsClient(companyA);
    const { skill, cacheScope } = await skills.get(SHARED_SKILL_URI);
    expect(cacheScope).toBe("private");
    expect(skill.frontmatter.name).toBe("monthly-sales-review");
    await expect(skills.get("skill://unknown/SKILL.md")).rejects.toThrow(/No skill is served/);
    await client.close();
  });

  it("serves SKILL.md through resources/read with matching size, digest and frontmatter", async () => {
    const { client, skills } = await connectedSkillsClient(companyA);
    const { skill } = await skills.get(SHARED_SKILL_URI);
    const file = await skills.read(skill);
    expect(file.verified).toBe(true);
    expect(file.frontmatter?.name).toBe("monthly-sales-review");
    expect(file.text).toContain("get_sales_summary");
    expect(file.text).toContain("list_orders");
    await client.close();
  });

  it("does not serve files outside the published manifest", async () => {
    const { client, skills } = await connectedSkillsClient(companyA);
    const { skill } = await skills.get(SHARED_SKILL_URI);
    await expect(skills.read(skill, "secret.md")).rejects.toThrow();
    await client.close();
  });
});

describe("per-company company-playbook isolation", () => {
  it("lists only the shared skill and the caller's own playbook, cached privately", async () => {
    const uriA = await companyPlaybookUri(companyA.orgId);
    const uriB = await companyPlaybookUri(companyB.orgId);
    expect(uriA).not.toBe(uriB);

    const { client: clientA, skills: skillsA } = await connectedSkillsClient(companyA);
    const { client: clientB, skills: skillsB } = await connectedSkillsClient(companyB);
    const listingA = await skillsA.list();
    const listingB = await skillsB.list();

    expect(listingA.cacheScope).toBe("private");
    expect(listingB.cacheScope).toBe("private");
    expect(listingA.skills.map((entry) => entry.uri)).toEqual([SHARED_SKILL_URI, uriA]);
    expect(listingB.skills.map((entry) => entry.uri)).toEqual([SHARED_SKILL_URI, uriB]);
    expect(listingA.skills.every((entry) => entry.frontmatter.name !== "company-playbook" || entry.uri === uriA)).toBe(true);
    const playbookA = listingA.skills.find((entry) => entry.uri === uriA)!;
    const playbookB = listingB.skills.find((entry) => entry.uri === uriB)!;
    expect(settingsHashOf(playbookA)).toBeTruthy();
    expect(settingsHashOf(playbookB)).toBeTruthy();
    expect(settingsHashOf(playbookA)).not.toBe(settingsHashOf(playbookB));
    expect(digestOf(playbookA)).not.toBe(digestOf(playbookB));
    await Promise.all([clientA.close(), clientB.close()]);
  });

  it("refuses skills/get for another company's playbook URI", async () => {
    const uriA = await companyPlaybookUri(companyA.orgId);
    const uriB = await companyPlaybookUri(companyB.orgId);
    const { client: clientA, skills: skillsA } = await connectedSkillsClient(companyA);
    const { client: clientB, skills: skillsB } = await connectedSkillsClient(companyB);

    const ownA = await skillsA.get(uriA);
    expect(ownA.cacheScope).toBe("private");
    expect(ownA.skill.frontmatter.name).toBe("company-playbook");
    await expect(skillsA.get(uriB)).rejects.toThrow(/No skill is served/);

    const ownB = await skillsB.get(uriB);
    expect(ownB.cacheScope).toBe("private");
    await expect(skillsB.get(uriA)).rejects.toThrow(/No skill is served/);
    await Promise.all([clientA.close(), clientB.close()]);
  });

  it("verifies the caller's playbook through resources/read and refuses the other company's", async () => {
    const uriA = await companyPlaybookUri(companyA.orgId);
    const uriB = await companyPlaybookUri(companyB.orgId);
    const { client: clientA, skills: skillsA } = await connectedSkillsClient(companyA);
    const { client: clientB, skills: skillsB } = await connectedSkillsClient(companyB);

    const { skill: entryA } = await skillsA.get(uriA);
    const { skill: entryB } = await skillsB.get(uriB);
    const fileA = await skillsA.read(entryA);
    const fileB = await skillsB.read(entryB);
    expect(fileA.verified).toBe(true);
    expect(fileB.verified).toBe(true);
    expect(fileA.text).toContain("120000 USD");
    expect(fileA.text).not.toContain("45000 EUR");
    expect(fileB.text).toContain("45000 EUR");
    expect(fileB.text).not.toContain("120000 USD");

    // Direct resources/read on the other company's URI fails closed.
    await expect(clientA.readResource({ uri: uriB })).rejects.toThrow();
    await expect(clientB.readResource({ uri: uriA })).rejects.toThrow();
    // Even presenting another company's entry to SkillsClient fails verification.
    await expect(skillsA.read(entryB)).rejects.toThrow();
    await Promise.all([clientA.close(), clientB.close()]);
  });

  it("returns cacheScope private on resources/read", async () => {
    const uriA = await companyPlaybookUri(companyA.orgId);
    const { client, skills } = await connectedSkillsClient(companyA);
    const { skill } = await skills.get(uriA);
    const raw = await client.readResource({ uri: skill.uri });
    expect((raw as unknown as { cacheScope?: string }).cacheScope).toBe("private");
    await client.close();
  });

  it("changes the playbook file digest whenever its settings change", async () => {
    const settings = defaultSettings();
    const uriA = await companyPlaybookUri(companyA.orgId);
    const { client, skills } = await connectedSkillsClient(companyA, settings);

    const first = (await skills.get(uriA)).skill;
    const firstDigest = digestOf(first);
    expect(settingsHashOf(first)).toBeTruthy();

    settings.set(companyA.orgId, {
      ...settings.get(companyA.orgId)!,
      salesTargets: "Q4 revenue 130000 USD",
    });
    const second = (await skills.get(uriA)).skill;
    const secondDigest = digestOf(second);
    expect(secondDigest).not.toBe(firstDigest);
    expect(settingsHashOf(second)).not.toBe(settingsHashOf(first));
    expect((await skills.read(second)).text).toContain("130000 USD");
    await client.close();
  });
});
