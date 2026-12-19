import { expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isAllowedCimdDocument } from "../src/auth.ts";

const redirectStatuses = [301, 302, 303, 307, 308] as const;

for (const status of redirectStatuses) {
  it(`rejects CIMD HTTP ${status} redirects`, async () => {
    const fetchResource = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status, headers: { location: "https://attacker.example/next" } }),
    );

    await expect(
      fetchClientMetadataResource("https://client.example/metadata", undefined, fetchResource),
    ).rejects.toThrow(`HTTP ${status}`);
    expect(fetchResource).toHaveBeenCalledWith(
      new URL("https://client.example/metadata"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });
}

it("passes 304 Not Modified through for If-None-Match revalidation", async () => {
  const fetchResource = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(null, { status: 304, headers: { etag: '"cached-version"' } }),
  );
  const headers = new Headers({ "If-None-Match": '"cached-version"' });

  const response = await fetchClientMetadataResource(
    "https://client.example/metadata",
    { headers },
    fetchResource,
  );

  expect(response.status).toBe(304);
  expect(response.headers.get("etag")).toBe('"cached-version"');
  expect(fetchResource).toHaveBeenCalledWith(
    new URL("https://client.example/metadata"),
    expect.objectContaining({ redirect: "manual", headers }),
  );
});

it("restricts CIMD lookups to Claude and ChatGPT first-party origins", () => {
  expect(isAllowedCimdDocument("https://claude.ai/oauth/mcp-oauth-client-metadata")).toBe(true);
  expect(isAllowedCimdDocument("https://chatgpt.com/oauth/client.json")).toBe(true);
  expect(isAllowedCimdDocument("https://attacker.example/client.json")).toBe(false);
  expect(isAllowedCimdDocument("http://claude.ai/client.json")).toBe(false);
});
