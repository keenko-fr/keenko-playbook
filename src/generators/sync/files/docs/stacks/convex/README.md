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
