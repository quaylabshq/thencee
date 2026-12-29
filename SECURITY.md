# Security policy

Thencee is alpha software with no stable release series yet. Desktop builds are published on [GitHub](https://github.com/quaylabshq/thencee/releases) as prereleases.

Security fixes land on `main` and ship in the next release. Only the newest release of each component (desktop app, CLI, and self-hosted server) gets fixes. Fixes are not backported to older versions.

## Report a vulnerability privately

[Report a vulnerability](https://github.com/quaylabshq/thencee/security/advisories/new) through GitHub’s private reporting form. You can also reach it from this repository’s **Security** tab. If you can’t use the form, email [pratham@quaylabs.dev](mailto:pratham@quaylabs.dev).

Do not open a public issue containing exploit details, credentials, session transcripts, or environment values.

Include:

- The affected version or commit.
- The component: desktop app, CLI, hosted server, or self-hosted server.
- Steps to reproduce, using synthetic data and only the minimum needed.
- The impact: what someone could read, change, or run.

## What happens next

The [maintainers](CONTRIBUTING.md#maintainers-and-governance) handle reports.

1. **Acknowledge:** we aim to reply within 3 business days.
2. **Triage:** we aim to confirm whether we can reproduce the problem, and how serious it is, within 10 business days.
3. **Fix:** we work on the fix privately and ship it in the next release.
4. **Disclose:** we agree on timing with you before details are made public. We credit you if you want.

These are targets, not guarantees. No security audit is implied.

## In scope

The [security model](docs/security-model.md) describes data flows and trust boundaries. Reports about these areas are especially useful:

- **Shared memories and instructions:** content reaching people without access, or shared instructions being installed without the required local review.
- **Shared skills and their scripts:** running a shared script without the approval it requires, or unsafe paths, links, or files in a skill or ZIP import.
- **Session secret redaction:** a recognized secret format leaving the Mac in a shared session. Redaction cannot catch every secret, so an unrecognized format is a known limit, though we still want to hear about it.
- **Handoff links:** opening a Team link without project membership, opening an expired or revoked link, or a link including content its creator did not select. Anyone who has an **Everyone** link can open it [by design](docs/usage.md#native-resources).
- **Project access and revocation:** reading or changing items beyond a person’s permissions, or keeping access to the service after it is revoked. Revocation [cannot erase](docs/governed-sharing.md#local-installation-and-revocation) files already downloaded.
- **Release integrity:** tampering with a published download, or getting past the signature and version checks in [desktop updates](docs/desktop-updates.md).

## Accidental credential exposure

Revoke or rotate an exposed credential first. Removing a file or rewriting Git history does not invalidate a credential or remove copies others may already have. Privately coordinate any history, release-asset, or log cleanup with the maintainers.

## Self-hosting

Self-hosting operators are responsible for their accounts, TLS, backups, host access, and private configuration. Never give a desktop client the authentication service’s signing secret or an administrative token.
