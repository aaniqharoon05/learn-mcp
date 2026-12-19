# Step 04: Auth Progress and Prompt 9 Notes

Live `/mcp` URL: https://learn-mcp-step-04.aaniq-mcp.workers.dev/mcp

## Progress

- Completed all nine prompts in the Step 04 README.
- Connected the server in Claude and ChatGPT and tested it in both clients.
- Project defence video: **pending**. I am moving on to Step 05 now and will add the video link in a separate Step 04 follow-up commit.
- Screenshots: **add `claude.png` and `chatgpt.png` after capturing the sign-in and notes tests**.
- Step 04 and Step 05 work will be saved in separate commits. I will not tag Step 04 as done until its remaining checklist evidence is complete.

## Practice answers
1B 2C 3D 4A 5B 6C 7A 8D 9C 10A 11B 12D 13C 14B 15A

## Project defence video

Pending. When recorded, add the link to a video of up to five minutes showing the app working, one tool end to end, one tenant-isolation decision, and one change I made.

## Prompt 9: SSO and Enterprise-Managed Authorization

## How SSO and connector OAuth fit together

SSO authenticates a person with their company's OIDC or SAML identity provider. Better Auth maps that identity to a Stockroom user and, for a provider linked to an organization, provisions the user as a member of that company. Stockroom still checks its own signed connector token, company membership, and role on each tool call. Claude or ChatGPT then completes the usual MCP OAuth authorization with Stockroom and receives a Stockroom token. The identity provider's sign-in is upstream of that connector authorization; it does not replace the connector token or Stockroom's permission checks.

## How Enterprise-Managed Authorization differs

With ordinary SSO plus connector OAuth, a person signs in and authorizes the MCP connection through Stockroom's OAuth flow. Enterprise-Managed Authorization lets the company's identity provider make the access decision centrally. The MCP client obtains a short-lived ID-JAG from the identity provider and presents it to the MCP authorization server's token endpoint; the server validates it and issues its own access token, without sending the user through the usual per-server authorization screen.

To accept an ID-JAG safely, Stockroom's authorization server would need to validate its signature against the trusted identity provider's published keys, check issuer, audience, and expiry, map the stable subject to a Stockroom user and company (using email only to link an existing account where appropriate), enforce Stockroom's authorization policy, and issue a Stockroom token with the correct MCP resource audience. It would also need to implement the JWT bearer token grant and advertise the Enterprise-Managed Authorization profile in OAuth metadata.

## Better Auth support check

As of 2026-12-19, Better Auth's official MCP and OAuth provider plugins do not document native ID-JAG acceptance or Enterprise-Managed Authorization metadata. The native-support request remains open ([Better Auth issue #10338](https://github.com/better-auth/better-auth/issues/10338)). A separate community plugin, [better-auth-id-jag](https://github.com/mmcintosh/better-auth-id-jag), exists, but this step does not add an unreviewed third-party grant implementation to the auth boundary. We therefore record the design and leave ID-JAG disabled until Better Auth supports it through a maintained official integration. The official [SSO plugin](https://better-auth.com/docs/plugins/sso) is supported and is enabled for OIDC and SAML.

## Reflection

1. i learn how a single connector is used by multiple users at a same time
2. fixing 403 error issues on auth is difficult
3. i learn more about how betterauth work and how i implement

