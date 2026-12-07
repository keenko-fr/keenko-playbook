# Convex

Use [`application-authority.md`](../../conventions/application-authority.md) to place application authority and web-runtime responsibilities.

## Workspace integration and development lifecycle

- Convex integration configuration belongs at the repository root because it coordinates the backend and web Nx projects. Root `convex.json` points to `packages/backend/convex`.
- `packages/backend/convex` is the only Convex source location. Do not create root `convex/` or `apps/web/convex` directories.
- Root `.env.local` is untracked local deployment state shared by the workspace. Let Convex create and maintain deployment-derived values such as `CONVEX_DEPLOYMENT` and `VITE_CONVEX_URL`; do not create the file manually or copy a URL from the dashboard.
- Run `bun run dev` from the workspace root on both fresh and configured repositories. It lets Convex establish and push the development deployment before starting the Nx application processes that consume `VITE_CONVEX_URL`; no separate setup command is part of the supported workflow.
- Missing `.env.local` is valid repository state. Generation, code generation, canonical validation, typecheck, tests, and builds must not require a configured Convex deployment.
- Validate `VITE_CONVEX_URL` when constructing the real Convex-backed application runtime, not eagerly at module import. There is no fake URL and no supported backend-less application mode.
- Production and preview deployment configuration is separate from local `.env.local`; supply their credentials and frontend deployment URL through the hosting or CI contract.
- Convex Auth v2 is the fixed authentication provider. `convex/convex.config.ts` registers the official auth and Google components. Google configuration is project-owned; WorkOS provisioning and webhooks are retired. Confect-authored inputs generate the deployment auth configuration and function boundaries. See `../convex-auth/README.md`.

Keep project-owned Convex source under `packages/backend/convex`. A Keenko release uses a native Nx migration only when supported persisted repository state needs transformation. See the [Keenko migration contract](../../core/migrations.md) for the N-1 support window.

## Persistence and queries

- Convex query determinism/caching rules still apply when queries are expressed through Confect/Effect.
- Use `_creationTime` unless a distinct business event timestamp exists.
- Keep explicit `updatedAt` only when last-update semantics are genuinely used.
- Application-owned timestamps use finite non-negative integer epoch milliseconds.
- Use generated system-field schemas/types rather than recreating `_id`/`_creationTime` manually.
- Generated Convex code is generator-owned.

## Authenticated identity references

Use the official Convex Auth v2 `getAuthUserId(ctx)` to resolve a live session to the application-owned User. Its JWT subject identifies a session, so neither `subject` nor `tokenIdentifier` is a durable business User ID. A provider-native account identifier is a separate deliberate infrastructure reference. Never merge users by email. Preserve existing identity relationships through a dedicated consumer migration. See [Convex Auth](../convex-auth/README.md).

## Native boundaries

Use native Convex APIs where components, workflows, HTTP/provider integration, generated/native APIs, reactive pagination, or third-party Convex libraries require or materially benefit from them. Native Convex React APIs may coexist with TanStack Query and Confect when an adapter does not expose or materially improve the required capability. Do not replace a correct native boundary merely to maximize adapter or Confect usage, and do not wrap generated Convex `api` in a Keenko facade.

Infinite-scroll and load-more interfaces use native reactive Convex pagination through `usePaginatedQuery`. URL-owned pagination instead uses TanStack Router plus TanStack Query with a normal Convex query and explicit cursor/pagination arguments. See `../tanstack-query/README.md` for the browser lifecycle split.

## React / TanStack Query

During creation, Keenko composes Convex and TanStack Query into the initial router/root baseline and establishes the shared helpers and schemas used by that fixed stack. Those application files become project-owned after creation rather than remaining Keenko-synchronized surfaces.

The official Convex CLI requires a configured deployment workflow to regenerate `convex/_generated/api.js` and `convex/_generated/api.d.ts`. The preset therefore seeds authentic first-party output matching its fixed initial module topology so a fresh repository can import, typecheck, test, and build before provisioning. These source-required files stay tracked and generator-owned; they are not a Keenko wrapper or a second implementation of Convex API generation.

Ordinary `bun run codegen` runs only deployment-independent generators, and `bun run check` must remain usable without a Convex deployment. After a Convex module-topology change, run the configured official `convex dev` workflow to refresh `convex/_generated/api.*`, review and commit the result, then rerun the ordinary offline check. The offline check consumes and validates the committed API surface, but cannot independently prove that deployment-bound output is fresh after a topology change.

For reactive Convex reads that fit the TanStack Query adapter, prefer `ConvexQueryClient` + TanStack Query with the generated Convex `api`. Browser callers consume encoded/plain-JavaScript representations by default; Effect/server consumers use Confect `refs`. See `../confect/README.md` for that representation boundary.

Reactive Convex queries normally do not need manual TanStack Query invalidation after Convex mutations; Convex pushes fresh results. Invalidate only resources that are genuinely non-reactive/external/ordinary Query-backed data.

Optimistic updates are optional UX improvements, not a default requirement. Use the supported Convex/integration mechanism and clear rollback semantics rather than maintaining duplicate React state.

Use official Convex agent skills as first-party operational guidance; Keenko documents architecture, not a fork of Convex instructions.
