# Keenko migrations

Native Nx migrations own supported upgrades of persisted Keenko consumer state. This contract follows KEE-14's native lifecycle and ownership boundary.

## Support window

Default direct forward support is immediately preceding stable → current stable. New projects start from the current release. Prereleases are not permanent supported origins. Older stable releases are outside the default direct-support window, and Keenko makes no default guarantee that an out-of-window project can recover through sequential historical releases. A release may explicitly widen its supported source window for a concrete requirement.

Migrations exist only when persisted project state requires transformation. Retain migration entries, implementations and assets only while a supported path or current behavior needs them. Published packages and Git tags preserve historical releases; the current package does not retain executable migrations solely for archaeology.

The current transition from published `1.0.7` replaces WorkOS with Convex Auth v2 and refreshes the managed dependency tuple. Its `2.0.0-convex-auth` migration converges exact versions, sections and presence in the root, backend, UI, shared and all `apps/*` packages classified with the Nx `type:app` tag. KEE-67 authorizes retirement of the historical WorkOS slots and unchanged Keenko compatibility assets. The migration preserves consumer source and data, adds the exact optional-peer metadata exception and required Bun/TypeScript configuration, and rejects conflicting customizations before mutation. Application source and existing identity/business data remain consumer-owned. See [Convex Auth](../stacks/convex-auth/README.md) for consumer source and identity responsibilities.

## Native lifecycle

Inspect and resolve any existing plan before generating another one. Nx can replace a plan without proving that its entries ran.

```sh
bun x nx migrate keenko@<target>
bun install
if [ -f migrations.json ]; then
  bun x nx migrate --run-migrations
fi
bun install
bun x nx sync
bun run codegen
bun run check
```

For published `1.0.7` → the current candidate, inspect the new plan and require `keenko` / `2.0.0-convex-auth`. After the second install, verify the managed slots and installed versions match the target tuple, including each classified application. Run applicable native migrations when Nx produces a migration plan. If none apply, Nx may create no `migrations.json`; continue with the second install and sync. Do not create a no-op migration or synthetic plan.

After every planned entry and final verification succeeds, archive the completed plan outside the default `migrations.json` path with the source/target versions and verification evidence. A retained plan is not a completion receipt and can refer to factories removed by a later release.

The second `bun install` is unconditional. Migrations can change dependency manifests after the first install. Bun alone reconciles installed packages and regenerates `bun.lock`; migrations never text-edit or merge the lockfile.

## Recognition and ownership

Keenko-managed dependency slots remain Keenko-owned after generation. When a release requires a migration, it must converge managed slots to the target compatibility tuple even when the consumer changes the version, moves the slot between dependency sections or deletes it. An upgrade with no persisted-state transformation does not require a repair-only migration. This rule does not authorize arbitrary source or configuration reconciliation.

- Recognized source baseline: migrate deterministically.
- Recognized target baseline: no-op.
- Managed dependency slots present in the target compatibility baseline: converge presence, dependency section, and exact version, including consumer-modified, moved, or deleted slots. Consumer changes do not transfer slot ownership.
- Other semantic fields with conflicting project-owned customization: fail before mutation with an actionable conflict and require manual reconciliation.
- Unrelated project-owned state: preserve unchanged.

Keenko migrations do not prove semantic equivalence of arbitrary project-owned customization. Behaviorally compatible custom configuration or source state can still require manual reconciliation. Preserve project-owned dependencies and customizations. The managed dependency-slot rule does not extend automatically to source or configuration, and does not decide removal of packages absent from a future compatibility tuple.

Match the smallest Keenko-owned semantic field needed for the migration. Do not require unrelated surrounding project-owned state to match the generated baseline. Identify ownership from supported baseline structure, not from incidental effects on the same tool or file class.

## Implementation and verification

Do not build general semantic analyzers, control-flow/dataflow solvers, glob-algebra engines, or equivalent inference machinery solely to recognize arbitrary customized project state. AST parsing, glob matching, and other structured tools are appropriate for narrow deterministic matching of known Keenko-owned source or target state. Formatter-only differences may be normalized without interpreting custom behavior.

Conflicts must be detected before applying partial migration writes to the caller tree. Validate every required owned field and stage the complete migration before applying it. A conflict must leave caller state unchanged.

Verify recognized source upgrades, recognized target no-ops, preservation of unrelated state, actionable conflicts without mutation, and idempotent reruns through the native Nx lifecycle.

## Residual-plan recovery

A plan describes work; the installed package version does not prove that work ran. Classify it before changing packages or generating a new plan:

| Situation | Safe action |
| --- | --- |
| An entry is not satisfied, or its state is unknown | Preserve the plan. Restore the exact published package containing its factory in a controlled checkout and run that entry through Nx. Resolve conflicts before proceeding. |
| Every entry is satisfied, but no execution receipt exists | Verify each postcondition and preserve the review evidence. Archive the reviewed plan; do not describe this as an executed migration. |
| Execution completed and verification passed, but the plan remains | Archive the completed plan with its evidence before the next upgrade. |
| A new plan targets the next release | Inspect package, names, versions and factories; install its target packages, execute all applicable entries, reinstall and verify. |

Nx has no durable receipt proving that a residual entry ran. `--exclude-applied-migrations` uses version information, not consumer postconditions, and is not a substitute for this review. Keenko provides no automatic deletion or alternate migration runner. Historical recovery instructions remain in their published release; they do not widen the current direct-support window.
