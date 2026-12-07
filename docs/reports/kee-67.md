# KEE-67 qualification

Implementation and qualification of the accepted Convex Auth v2 replacement alongside the existing dependency refresh. No public release or consumer identity/data mutation is authorized by this report.

## Accepted exception

The human accepted Q1 after Griller investigation. The exact published `@convex-dev/auth@2.1.0` exports official test helpers as TypeScript. They import `convex-test` and `vite/client`, declared upstream only as development dependencies. A five-role isolated workspace reproduced TS2307/TS2688 without the correction.

The root native Bun `packageExtensions["@convex-dev/auth@2.1.0"]` adds optional peers `convex-test: ^0.0.65` and `vite: ^8.0.16` with `peerDependenciesMeta.optional = true`. These are the upstream development ranges. No helper, authentication runtime, package export or compiler strictness is patched. The package's published files remain unchanged; effective resolution edges live in the Bun lockfile. Frozen and ordinary installs reproduce them without a phantom fallback.

Bun package extensions require Bun >=1.4.4. The reference is 1.4.5. Focused qualification passed on Bun 1.4.4 with Node 24.15.0 as well as the reference installation. The backend enables `allowImportingTsExtensions` for the official source exports while retaining `noEmit`, existing strictness and the existing repository skipLibCheck policy. The helper's separate declaration and runtime checks explicitly use `strict: true` and `skipLibCheck: false`.

Remove this exact exception when a corrected upstream release supplies compatible metadata and passes strict official-helper typechecking/execution, fresh packed-product and supported upgrade acceptance. Recheck upstream at qualification cutoff; latest was still 2.1.0. No generic patch framework is introduced. [Bun package extensions](https://bun.sh/docs/pm/package-extensions).

## Architecture and ownership

- Convex Auth owns accounts/sessions. Fresh application source owns an empty `users` table, the Google user callback and localized sign-in UI.
- The official React provider restores browser sessions. Public pages retain SSR and TanStack CSRF middleware. A protected backend operation uses `getAuthUserId`, which resolves a live session to an application User. JWT subject is a session ID.
- Backend authorization remains operation-specific and consumer-owned. No provider abstraction, optional auth module, generic RBAC or custom authentication framework.
- The native Nx migration converges managed slots, retires only historical backend/app WorkOS slots and removes the recognized patch mapping/asset and unchanged provisioning configuration. Foreign slots, unrelated patches/extensions, application source and identity data remain untouched. Customized or shared patch assets, conflicting extension/provisioning state and explicit incompatible compiler overrides reject before writes.
- The migration adds native optional-peer metadata, the backend TypeScript extension setting and the required Bun engine/package-manager baseline. The recognized generated Bun 1.4.3 CI scalar advances to the reference; custom CI configuration remains project-owned.
- Consumers explicitly adapt application code and existing identities. Never merge by email or reassign business identities. Anoulà needs its dedicated identity migration preserving durable User IDs and business/history/audit relationships from ANO-6/ANO-31 and the journey requirements of ANO-41.

## Compatibility decisions

| Hold or coupled family | Current evidence and selection |
| --- | --- |
| Confect | core/server/cli/test 11.0.0 aligned; server requires Convex ^1.48.0 and Effect/platform ~4.1.0. Convex 1.51.1 satisfies the peer. |
| Effect family | Retain 4.1.7. Latest 4.2.0 exceeds Confect 11's ~4.1.0 contract. Runtime resolution is verified from packed public-registry installs and consumers. |
| TSGo | 0.76.0 is the highest published stable. The registry latest tag still points to 0.74.2. Retain the exact newer stable rather than letting tag discovery downgrade it. |
| Nx | 24.1.1 stable family aligned, including generated @nx/workspace and repository @nx/js. The newer next tag is 24.2.0-beta.2 and is discovery only. |
| TypeScript | Nx 24.1.1 declares ^5.8.0 or ^6.0.0 and uses the JavaScript compiler API. Keep 6.0.3 plus the separate TypeScript 7.0.2 native alias. |
| Effect lint | Current 0.32.4 was inspected and probed against owned source. It mandates tagged constructors and bans required section comments. Retain 0.27.1 under the existing convention hold; do not silently adopt a new source convention. |
| WorkOS SDK | Removed from the target tuple and hold map. Do not qualify WorkOS AuthKit 0.3.0 or adapt its obsolete patch. |

Confect 11 requires generated table handles in reader/writer calls, generated builders without a runtime schema argument, and generated table names in test layers. The fixtures/guidance adopt those official APIs while retaining the same cardinality, codec, domain error and transaction rollback assertions. Raw Convex contexts continue to use table-name strings.

Managed slot formula: 17 root + 32 per application + 11 backend + 14 UI + 1 shared. One application has 75 slots; three applications have 139. The metadata exception is not a dependency slot.

## Verification status

Local qualification uses Node 24.15.0, the supported minimum, and Bun 1.4.5. The following checks passed after the fixes:

- `bun run check`: formatting, active lint policy, native TypeScript checking, 18 Bun tests with 557 assertions, 195 Vitest tests, packed-distribution dry run and native release-version verification. Existing Effect diagnostic warnings remain warnings.
- `bun run test:product`: cold packed runtime installation against public npm, fresh generation, real official auth-helper declaration/runtime typechecking and component-query execution, Confect 11 behavior, the complete testing tuple, canonical checks/build, deterministic shadcn integration, frozen/ordinary reinstalls and migration/sync/codegen idempotence.
- The same product run upgrades actual published `keenko@1.0.7` through native Nx preparation, both Bun installs, migration execution, sync, explicit fixture-owned source adaptation and canonical verification. It checks managed WorkOS retirement, unchanged consumer source before adaptation, the narrowly added compiler option and preservation of unrelated dependency slots.
- Built server responses for `/` and `/mon-espace` render their headings as HTML. The authenticated page renders session-loading state and no authenticated User before client restoration. This uses the real built TanStack server and official auth provider with a synthetic public Convex URL and no credentials. It does not contact Google or claim browser hydration acceptance.
- The focused five-role official-helper proof also passes on Bun 1.4.4 and Node 24.15.0, including strict declaration/runtime compilation, actual component-query tests and both reinstall modes.
- `git diff --check` passes.

Self-review covered identity ownership, the absence of email matching, backend denial, exact-version metadata, retirement conflicts, installed helper hashes, distribution contents and preservation of the original dependency-refresh work. Human release review and GitHub-owned release evidence remain required. The final registry recheck still reports auth 2.1.0. Intermediate failures were corrected; earlier partial results are not final acceptance.

The supported source is actual published Keenko 1.0.7. The neutral consumer's explicit auth source adaptation is separate from the Nx migration. The proof asserts that migration preserves consumer source, then adapts it as consumer-owned work, regenerates/commits fixture output and runs canonical verification. Real Anoulà identity mapping is never inferred from that empty-data fixture.

## Release gates still required

No public publication, deployment or Anoulà identity migration has been performed. Provisioned human Google OAuth/session-restoration/sign-out acceptance, real Anoulà migration/dogfood, and exact published-product acceptance remain gates before stable promotion. The implementation includes the separately invoked headed E2E command. Local component tests are not evidence of real Google provider acceptance.

## Full managed version comparison

This compares the released checkout with the combined in-progress refresh. The original five dirty refresh files were preserved and extended. Registry discovery was run for the managed map; pins remain owned by versions.ts.

| Package                                | Released baseline    | Selected target      |
| -------------------------------------- | -------------------- | -------------------- |
| `@base-ui/react`                       | 1.9.0                | 1.9.0                |
| `@confect/cli`                         | 10.3.1               | 11.0.0               |
| `@confect/core`                        | 10.3.1               | 11.0.0               |
| `@confect/server`                      | 10.3.1               | 11.0.0               |
| `@confect/test`                        | 10.3.1               | 11.0.0               |
| `@convex-dev/auth`                     | added                | 2.1.0                |
| `@convex-dev/react-query`              | 0.1.0                | 0.1.0                |
| `@convex-dev/workos-authkit`           | 0.2.10               | retired              |
| `@edge-runtime/vm`                     | 5.0.0                | 5.0.0                |
| `@effect/platform-node`                | 4.0.5                | 4.1.7                |
| `@effect/platform-node-shared`         | 4.0.5                | 4.1.7                |
| `@effect/tsgo`                         | 0.53.4               | 0.76.0               |
| `@effect/vitest`                       | 4.0.5                | 4.1.7                |
| `@fontsource-variable/inter`           | 5.3.0                | 5.3.0                |
| `@inlang/paraglide-js`                 | 2.29.0               | 3.5.0                |
| `@nx/devkit`                           | 23.3.0               | 24.1.1               |
| `@nx/oxlint`                           | 23.3.0               | 24.1.1               |
| `@nx/vitest`                           | 23.3.0               | 24.1.1               |
| `@nx/workspace`                        | added                | 24.1.1               |
| `@playwright/test`                     | 1.64.1               | 1.65.2               |
| `@tailwindcss/vite`                    | 4.3.3                | 4.3.5                |
| `@tanstack/create`                     | 0.71.0               | 0.71.15              |
| `@tanstack/devtools-vite`              | 0.8.5                | 0.8.7                |
| `@tanstack/intent`                     | 0.5.6                | 0.5.7                |
| `@tanstack/react-devtools`             | 0.10.13              | 0.10.15              |
| `@tanstack/react-form`                 | 1.33.5               | 1.33.6               |
| `@tanstack/react-query`                | 5.104.4              | 5.108.5              |
| `@tanstack/react-query-devtools`       | 5.104.4              | 5.108.5              |
| `@tanstack/react-router`               | 1.170.45             | 1.171.0              |
| `@tanstack/react-router-devtools`      | 1.167.2              | 1.167.5              |
| `@tanstack/react-router-ssr-query`     | 1.167.3              | 1.167.3              |
| `@tanstack/react-start`                | 1.169.3              | 1.170.1              |
| `@tanstack/react-table`                | 9.3.1                | 9.3.1                |
| `@tanstack/router-cli`                 | 1.167.45             | 1.168.2              |
| `@testing-library/dom`                 | 10.4.2               | 10.4.2               |
| `@testing-library/react`               | 16.3.3               | 16.3.3               |
| `@types/bun`                           | 1.4.3                | 1.4.5                |
| `@types/node`                          | 24.19.2              | 24.19.4              |
| `@types/react`                         | 19.3.0               | 19.3.3               |
| `@types/react-dom`                     | 19.3.0               | 19.3.0               |
| `@typescript/native`                   | npm:typescript@7.0.2 | npm:typescript@7.0.2 |
| `@vitejs/plugin-react`                 | 6.1.2                | 6.3.1                |
| `@workos-inc/authkit-react`            | 0.16.3               | retired              |
| `@workos-inc/node`                     | 10.14.0              | retired              |
| `@workos/authkit-tanstack-react-start` | 0.11.1               | retired              |
| `class-variance-authority`             | 0.7.1                | 0.7.1                |
| `cn`                                   | 0.5.0                | 0.5.2                |
| `convex`                               | 1.47.0               | 1.51.1               |
| `convex-test`                          | 0.0.62               | 0.0.76               |
| `effect`                               | 4.0.5                | 4.1.7                |
| `jsdom`                                | 30.1.3               | 31.0.1               |
| `lucide-react`                         | 1.59.0               | 1.88.0               |
| `nx`                                   | 23.3.0               | 24.1.1               |
| `oxfmt`                                | 0.73.0               | 0.81.0               |
| `oxlint`                               | 1.88.0               | 1.96.0               |
| `oxlint-plugin-effect`                 | 0.27.1               | 0.27.1               |
| `oxlint-tsgolint`                      | 7.0.2004             | 7.0.2009             |
| `react`                                | 19.3.1               | 19.3.1               |
| `react-dom`                            | 19.3.1               | 19.3.1               |
| `shadcn`                               | 4.22.1               | 4.24.1               |
| `tailwindcss`                          | 4.3.3                | 4.3.5                |
| `tw-animate-css`                       | 1.4.0                | 1.4.0                |
| `typescript`                           | 6.0.3                | 6.0.3                |
| `ultracite`                            | 8.0.1                | 8.3.2                |
| `vite`                                 | 8.3.4                | 8.4.1                |
| `vitest`                               | 5.0.5                | 5.1.2                |

## PR 67 independent-review corrections

All five Major findings are implementation corrections under the unchanged KEE-60/KEE-67 decisions.

1. Current root upgrade guidance now names published 1.0.7, the 1.0.8-convex-auth migration and consumer-owned source/identity responsibilities. The obsolete corrective-RC instructions and cutoff are removed from current guidance. Historical reports remain intact. Regression coverage checks current documentation against the supported source fixture and native migration.
2. The canonical Convex guide again includes native boundaries, reactive versus URL-owned pagination, application ownership, first-party generated API provenance, deployment-bound freshness limits, encoded representations, reactive invalidation, optimistic updates and official skills. Authentication-specific guidance still uses Convex Auth v2. Sync regression coverage protects the independent contracts.
3. The existing Auth-specific metadata validator uses the installed Effect SemVerRange API to examine selectors affecting 2.1.0, including wildcards, ranges and unions. Conflicting or indeterminate Auth selectors fail before migration writes. Disjoint versions and unrelated packages remain consumer-owned. No dependency or generic package-extension framework is added.
4. Preset generation invokes that same validator before generating files. It preserves consumer extensions and adds only the exact qualified correction. Regression tests prove preservation, conflict rejection without writes and unchanged qualified metadata.
5. The generated backend test now uses the official core to mint a real test token bundle for an application user. It proves protected backend access and refresh, verifies both original and refreshed identities are valid immediately before sign-out, then rejects both identities and both refresh tokens after sign-out. The application user remains. The test uses official registerCore/sessionIdentity exports and a synthetic issuer supplied by the native Vitest host configuration. It does not claim Google provider verification or real deployment acceptance. The neutral upgrade fixture explicitly adapts its own test-host configuration with its application source.

Repository checks pass on Node 24.15.0 and Bun 1.4.5 with 18 Bun tests/557 assertions and 195 Vitest tests. The strict official-helper installation/execution test also passes on Bun 1.4.4 with 19 assertions. The dependency manifests, lockfile, version map and current-role tuple remain byte-identical to the reviewed baseline. The final packed-product run passes fresh generation and the actual published 1.0.7 upgrade in 135.797 seconds, including canonical lint/typecheck/tests/build, session revocation, strict official-helper checks, public SSR, frozen/ordinary reinstall and migration/sync/codegen stability. The corrections are ready for independent Reviewer reinspection; no merge or public publication was performed.

## Approved release version

The human approved `2.0.0-rc.0` because replacing mandatory authentication breaks existing consumer source and requires a consumer-owned identity cutover. The earlier `1.0.8-rc.0` patch plan was never published. The native Nx `premajor` plan selects the new candidate, and `2.0.0-convex-auth` carries the same migration from published Keenko `1.0.7`. The implementation and qualified dependency tuple are frozen.
