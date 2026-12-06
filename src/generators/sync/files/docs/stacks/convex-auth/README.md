# Convex Auth v2

Convex Auth v2 is mandatory. Google OAuth is the canonical development and dogfood method. The application owns its authentication UI and `users` table; Convex Auth owns accounts and sessions. Additional methods are project-specific. No optional auth module, provider abstraction, custom authentication framework or generic RBAC.

Public pages retain SSR. Authentication uses the official React provider on the client by default. Show loading until session restoration finishes. A hidden UI control never authorizes a backend call.

Use official `setupConvexAuth`, `setupGoogle`, `ConvexAuthProvider`, `useSignInWithGoogle` and `useAuthActions`. Register native authentication functions through Confect's existing native-function bridge. Keep user callbacks application-owned. New Google accounts create new application users; never merge by email.

Backend operations use `getAuthUserId(ctx)` to resolve the live session to the application User. A JWT subject identifies a session, not the application's durable user. Do not persist it as business ownership. Business authorization checks the specific User, actor and resource facts required by each operation. Protect direct backend calls, including after sign-out or session revocation.

## Provisioning and verification

Generation, Confect codegen and normal deterministic checks require no credentials. The deployment uses the official `convexAuthProvider()` and deployment-managed signing keys. Google OAuth requires project-owned `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` and provider callback registration at `<deployment site URL>/oauth/google/callback`. Configure `SITE_URL` to the frontend origin; development defaults to `http://localhost:3210`. Do not store secrets in source or retain WorkOS staging/provisioning assumptions.

Provisioned Google sign-in, reload/session restoration, sign-out and backend denial are a separate acceptance layer. Provider interaction remains human-operated. Never store Google test-account credentials for unattended login. Packed-product, exact published-product and real-consumer migration/dogfood acceptance precede stable promotion.

## Supported upgrade

Keenko owns managed infrastructure, dependency slots, compatibility assets and guidance. Nx migrations remove obsolete managed WorkOS dependencies and the unchanged Keenko AuthKit patch. Consumer-customized patches require explicit reconciliation. Bun regenerates the lockfile through `nx migrate → install → run migrations → install → sync → codegen → check`.

Consumers own application source and existing identity/business data. Use Bun >=1.4.4 for both installs and update project-owned CI/runtime pins to the qualified Bun reference. The migration updates the recognized generated CI Bun 1.4.3 pin; custom runner configurations remain consumer-owned. Before the final check, replace WorkOS imports, routes, providers, lifecycle handling and callbacks deliberately using the new baseline as reference, then regenerate application output. Keenko does not rewrite consumer authentication source or reassign identities. Preserve User IDs, relationships, history and provenance. Existing consumers require a dedicated verified identity mapping and cutover plan. Never automatically link by email or delete cloud identities.

[Official setup](https://docs.convex.dev/auth/convex-auth/getting-started), [OAuth](https://docs.convex.dev/auth/convex-auth/methods/oauth), [existing user data](https://docs.convex.dev/auth/convex-auth/migrating/existing-user-data).
