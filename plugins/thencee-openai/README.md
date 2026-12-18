# Thencee plugin for OpenAI's plugin directory

OpenAI lists a plugin once for ChatGPT and Codex. This folder builds the ZIP that is uploaded there from the [Thencee plugin](../thencee/README.md): its icon and the skills in [the desktop package](../thencee-desktop/skills), which include the local handoff, with a root `plugin.json` in the Agent Plugins format and an `mcp.json` that names Hosted MCP. It connects to Thencee Cloud, and the person signs in from ChatGPT or Codex. The package holds nothing that runs.

```sh
node plugins/thencee-openai/scripts/package.mjs
```

The ZIP is written to `artifacts/thencee-openai-plugin-<version>.zip`. The command uploads nothing, and it ends by listing what the package still needs before it can be submitted for review.

## What is here

- `openai.json` holds what only OpenAI reads: the listing text, the release notes, and the Hosted MCP address with its sign-in addresses. The name, version, description, author and license come from the plugin's own manifest.
- `review.draft.json` holds five positive and three negative review cases. They are drafts: nobody has run them with a reviewers' test account. Once they have been run and corrected, save the file as `review.json`, add `demo_recording_url`, and the packager includes it.
- `scripts/package.mjs` checks the listing against the limits OpenAI documents and builds the ZIP.

Reviewers' sign-in details are entered in OpenAI's dashboard. Never put them in this folder.

## Review cases

The cases in `review.draft.json` were checked against the Hosted MCP tool catalog and service code, not run. Each needs this sample data on the reviewers' test account:

- **Review Sample**, a team project with Hosted MCP turned on, chosen when the connection is approved. It holds a published memory about release checks, at least one instruction file and a plan.
- A second account in Review Sample that has shared at least one session there, for the teammate case.
- **Review Other**, a project the test account belongs to but does not choose when it approves the connection, for the negative access case.
- A connection approved with memories, plans and instructions, sessions, and updates (write access), so `create_memory` is offered.

The negative members case relies on the plugin having no member or permission tools. The credentials case relies on the service refusing text that holds a recognized credential format.

## Before submitting

The package still needs:

- A public customer support page for `supportURL`. `https://www.thencee.com/support` does not exist yet.
- The review cases run with the reviewers' test account in ChatGPT and Codex, then saved as `review.json`, with `demo_recording_url` for a recorded walkthrough of them.
- A reviewers' test account that signs in without email codes, magic links or MFA. Thencee Cloud offers GitHub, emailed codes and magic links, and no password sign-in, so this needs a decision first.

The service needs:

- To answer OpenAI's domain check at `https://mcp.thencee.com/.well-known/openai-apps-challenge` with the token the portal shows, as plain text.
- The service to answer as the issuer `https://api.thencee.com/hosted-mcp`, whose addresses `openai.json` names. That needs the release that makes each API origin its own issuer, and then `ORKA_HOSTED_MCP_ISSUER_ORIGIN=https://api.thencee.com` so that `mcp.thencee.com` advertises it. Until both are live, the metadata names `https://api.tryorka.ai/hosted-mcp` and sign-in from this package is not expected to work.
- To accept ChatGPT's callback, `https://chatgpt.com/connector_platform_oauth_redirect`, for dynamically registered clients. Production's callback list isn't in this repository, so check it before connecting.
- For ChatGPT Enterprise workspace domain restrictions only: OpenID Connect discovery, the `openid` and `email` scopes, and a UserInfo address that returns the account's `email` with `email_verified: true`. Advertise those scopes only once the server accepts them, because ChatGPT requests every scope the metadata lists.
