# Contributing to Thencee

Discuss substantial behavior or protocol changes in an issue before implementing them. Small fixes can go directly to a pull request.

## Getting started

1. Pick something small, such as a bug you hit or a docs fix.
2. Set up the part you’re changing: the [desktop app](README.md#develop), the [self-hosted server](server/README.md#direct-compose-and-development), or the [CLI](cli/README.md#development). The [local development guide](docs/development.md) and [architecture](docs/architecture.md) go deeper.
3. Make the change, run the checks that cover it, and open a pull request against `main`.

Use a minimal synthetic example when reporting a problem. Inspect attachments for private data and follow [SECURITY.md](SECURITY.md) for vulnerability reports or accidental exposure.

## Working on the code

- Run the applicable repository, lint, format, type, unit, browser, build and Rust checks in [Checks](.github/workflows/ci.yml). Use synthetic fixtures and isolated native homes where applicable. See [verification](docs/verification.md).
- The design system lives in [`packages/thencee-ui`](packages/thencee-ui/README.md), and the desktop app is moving onto it. For UI work, reuse the shared components in `apps/mac/src/components/ui` and existing tokens, and pass the [design system check](docs/verification.md#design-system-check).
- Reuse existing protocol schemas, native commands, hooks and shared components. Bind asynchronous results to the selected resource and revision, clear stale content and let failed reads retry.
- Preserve app identifiers, Keychain services, account storage and sync contracts. Include an explicit migration for an intentional compatibility change. Keep lockfiles committed and exclude credentials, database copies, logs, build outputs and native session history.

## Pull request expectations

- Include tests, or evidence that the change works. Describe the exact revision, the checks run, and the evidence limits.
- Update the docs when behavior changes.
- Note the security impact when a change touches sharing, permissions, redaction, or releases.
- Explain new feature dependencies and lint exemptions.

## Maintainers and governance

[@prathameshagrawal](https://github.com/prathameshagrawal) and [@whysosaket](https://github.com/whysosaket) maintain Thencee. Both can merge pull requests and cut releases.

- **Review:** a maintainer reviews outside contributions and merges them when they’re ready.
- **Decisions:** larger changes start in an issue. Raise disagreements there or in the pull request. The maintainers decide together.
- **New maintainers:** existing maintainers invite people who have a record of good contributions and reviews.

## License

By contributing, you agree that your contribution is licensed under the [GNU GPL version 3 only](LICENSE), the license of this project. There is no contributor license agreement or sign-off requirement. Parts that carry their own license, such as the [protocol package](server/packages/protocol/LICENSE), keep it.
