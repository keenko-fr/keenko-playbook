import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { readJson, updateJson, writeJson, type Tree } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { Effect as E, FileSystem, Layer as L, Option as O, Path } from "effect";
import { describe, expect } from "vitest";

import { convexAuthExtensionKey, convexAuthTestExtension } from "../compatibility/convex-auth.js";
import type { PackageJson } from "../generators/helpers.js";
import { presetProgram } from "../generators/preset/preset.js";
import migrate from "./managed-dependencies.js";

const fixture = E.gen(function* () {
  const tree = createTreeWithEmptyWorkspace();
  yield* presetProgram(tree, { name: "supported" });
  tree.delete(".oxfmtrc.json");
  tree.write("bun.lock", "Bun-owned lockfile");
  return tree;
}).pipe(E.provide(L.mergeAll(NodeFileSystem.layer, NodePath.layer)));
const run = (tree: Tree) =>
  E.suspend(() => O.match(O.fromUndefinedOr(migrate(tree)), { onNone: () => E.void, onSome: (result) => E.promise(() => result) }));
const paths = [
  "package.json",
  "apps/web/package.json",
  "packages/backend/package.json",
  "packages/ui/package.json",
  "packages/shared/package.json",
];

describe("current supported managed dependency convergence", () => {
  it.live(
    "repairs changed, moved, deleted and duplicate slots across every role, preserves unrelated state and reruns without writes",
    () =>
      E.gen(function* () {
        const tree = yield* fixture;
        const canonical = Object.fromEntries(paths.map((path) => [path, readJson<PackageJson>(tree, path)]));
        for (const path of paths)
          updateJson<PackageJson>(tree, path, (manifest) => {
            const section = Object.keys(manifest.devDependencies ?? {}).length > 0 ? "devDependencies" : "dependencies";
            const opposite = section === "dependencies" ? "devDependencies" : "dependencies";
            const entries = manifest[section] ?? {};
            manifest[section] = entries;
            const names = Object.keys(entries).filter((name) => !name.startsWith("@supported/"));
            entries[names[0]] = "consumer-changed";
            if (names[1]) {
              manifest[opposite] = { ...manifest[opposite], [names[1]]: entries[names[1]] };
              Reflect.deleteProperty(entries, names[1]);
            }
            if (names[2]) Reflect.deleteProperty(entries, names[2]);
            if (names[3]) manifest[opposite] = { ...manifest[opposite], [names[3]]: "duplicate" };
            manifest.dependencies = { ...manifest.dependencies, "consumer-owned": "^7.0.0" };
            manifest.scripts = { ...manifest.scripts, custom: "owned" };
            return manifest;
          });
        yield* run(tree);
        for (const path of paths) {
          const actual = readJson<PackageJson>(tree, path);
          const expected = canonical[path];
          expect(actual).toEqual({
            ...expected,
            dependencies: { ...expected.dependencies, "consumer-owned": "^7.0.0" },
            scripts: { ...expected.scripts, custom: "owned" },
          });
        }
        expect(tree.read("bun.lock", "utf-8")).toBe("Bun-owned lockfile");
        const changes = tree.listChanges();
        yield* run(tree);
        expect(tree.listChanges()).toEqual(changes);
      })
  );

  it.live("leaves already canonical manifests byte-identical", () =>
    E.gen(function* () {
      const tree = yield* fixture;
      const before = tree.listChanges();
      yield* run(tree);
      expect(tree.listChanges()).toEqual(before);
    })
  );

  it.live("prevalidates every manifest before applying a repair", () =>
    E.gen(function* () {
      const tree = yield* fixture;
      updateJson<PackageJson>(tree, "package.json", (manifest) => ({ ...manifest, devDependencies: {} }));
      tree.write("packages/shared/package.json", '{"dependencies":null}');
      const before = tree.listChanges();
      expect(() => migrate(tree)).toThrow();
      expect(tree.listChanges()).toEqual(before);
    })
  );

  it.live("refuses ambiguous application classification before applying any repair", () =>
    E.gen(function* () {
      const tree = yield* fixture;
      updateJson<PackageJson>(tree, "package.json", (manifest) => ({ ...manifest, devDependencies: {} }));
      writeJson(tree, "apps/ambiguous/package.json", { nx: { tags: ["type:app", "type:lib"] } });
      const before = tree.listChanges();
      expect(() => migrate(tree)).toThrow("unambiguous application classification");
      expect(tree.listChanges()).toEqual(before);
    })
  );

  it.live("replicates the application tuple to renamed and sibling classified apps", () =>
    E.gen(function* () {
      const tree = yield* fixture;
      const expected = readJson<PackageJson>(tree, "apps/web/package.json");
      tree.rename("apps/web/package.json", "apps/portal/package.json");
      writeJson(tree, "apps/admin/package.json", {
        dependencies: {
          ...Object.fromEntries(Object.entries(expected.dependencies ?? {}).filter(([name]) => name.startsWith("@supported/"))),
          "consumer-owned": "^7.0.0",
        },
        nx: { tags: ["type:app"] },
      });
      yield* run(tree);
      const admin = readJson<PackageJson>(tree, "apps/admin/package.json");
      expect(admin.dependencies).toEqual({ ...expected.dependencies, "consumer-owned": "^7.0.0" });
      expect(admin.devDependencies).toEqual(expected.devDependencies);
      expect(readJson(tree, "apps/portal/package.json")).toEqual(expected);
    })
  );
});

describe("KEE-67 infrastructure retirement", () => {
  const legacy = E.gen(function* () {
    const tree = yield* fixture;
    const fs = yield* FileSystem.FileSystem;
    const pathsService = yield* Path.Path;
    const patch = yield* fs.readFileString(
      yield* pathsService.fromFileUrl(new URL("../../tests/fixtures/retired-workos.patch", import.meta.url))
    );
    const config = yield* fs.readFileString(
      yield* pathsService.fromFileUrl(new URL("../../tests/fixtures/retired-workos-convex.json", import.meta.url))
    );
    tree.write("patches/keenko-workos-authkit-0.2.10.patch", patch);
    tree.write("patches/consumer.patch", "consumer patch");
    tree.write("convex.json", config);
    tree.write(
      ".github/workflows/check.yml",
      'custom: preserve\nsteps:\n  - uses: oven-sh/setup-bun@pinned\n    with:\n      bun-version: "1.4.3"\n'
    );
    updateJson<PackageJson>(tree, "package.json", (manifest) => ({
      ...manifest,
      packageExtensions: { "consumer@1": { dependencies: { other: "1.0.0" } } },
      patchedDependencies: {
        "@convex-dev/workos-authkit@0.2.10": "patches/keenko-workos-authkit-0.2.10.patch",
        "consumer@1.0.0": "patches/consumer.patch",
      },
    }));
    updateJson<PackageJson>(tree, "apps/web/package.json", (manifest) => ({
      ...manifest,
      devDependencies: { ...manifest.devDependencies, "@workos/authkit-tanstack-react-start": "moved" },
    }));
    updateJson<PackageJson>(tree, "packages/backend/package.json", (manifest) => ({
      ...manifest,
      devDependencies: { ...manifest.devDependencies, "@convex-dev/workos-authkit": "customized", "@workos-inc/node": "10.14.0" },
    }));
    updateJson<PackageJson>(tree, "package.json", (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, "@workos-inc/node": "consumer-owned-outside-managed-slot" },
    }));
    return tree;
  }).pipe(E.provide(L.mergeAll(NodeFileSystem.layer, NodePath.layer)));

  it.live("retires owned WorkOS state, supplies optional test peers and preserves consumer patches/source/data", () =>
    E.gen(function* () {
      const tree = yield* legacy;
      tree.write("packages/backend/confect/project.ts", "consumer identity source");
      tree.write("docs/project/identity-data.json", "consumer data");
      yield* run(tree);
      const root = readJson<{ packageExtensions: object; patchedDependencies: object }>(tree, "package.json");
      expect(root.packageExtensions).toEqual({
        "consumer@1": { dependencies: { other: "1.0.0" } },
        [convexAuthExtensionKey]: convexAuthTestExtension,
      });
      expect(root.patchedDependencies).toEqual({ "consumer@1.0.0": "patches/consumer.patch" });
      expect(tree.exists("patches/keenko-workos-authkit-0.2.10.patch")).toBe(false);
      expect(tree.read("patches/consumer.patch", "utf-8")).toBe("consumer patch");
      expect(readJson<PackageJson>(tree, "package.json").dependencies?.["@workos-inc/node"]).toBe("consumer-owned-outside-managed-slot");
      expect(readJson(tree, "convex.json")).not.toHaveProperty("authKit");
      expect(tree.read(".github/workflows/check.yml", "utf-8")).toContain('bun-version: "1.4.5"');
      expect(tree.read(".github/workflows/check.yml", "utf-8")).toContain("custom: preserve");
      for (const path of ["apps/web/package.json", "packages/backend/package.json"])
        for (const section of ["dependencies", "devDependencies"] as const)
          for (const name of ["@convex-dev/workos-authkit", "@workos-inc/node", "@workos/authkit-tanstack-react-start"])
            expect(readJson<PackageJson>(tree, path)[section]).not.toHaveProperty(name);
      expect(tree.read("packages/backend/confect/project.ts", "utf-8")).toBe("consumer identity source");
      expect(tree.read("docs/project/identity-data.json", "utf-8")).toBe("consumer data");
      expect(tree.read("bun.lock", "utf-8")).toBe("Bun-owned lockfile");
      const before = tree.listChanges();
      yield* run(tree);
      expect(tree.listChanges()).toEqual(before);
    })
  );

  for (const selector of ["@convex-dev/auth@*", "@convex-dev/auth@^2", "@convex-dev/auth@>=2.0.0 <3"])
    it.live(`rejects overlapping ${selector} before any retirement or dependency writes`, () =>
      E.gen(function* () {
        const tree = yield* legacy;
        updateJson<PackageJson>(tree, "package.json", (manifest) => ({
          ...manifest,
          devDependencies: {},
          packageExtensions: {
            [convexAuthExtensionKey]: convexAuthTestExtension,
            [selector]: { dependencies: { vite: "1.0.0" } },
          },
        }));
        const before = tree.listChanges();
        expect(() => migrate(tree)).toThrow(/KEE-67.*selector/u);
        expect(tree.listChanges()).toEqual(before);
      })
    );

  for (const conflict of ["patch", "mapping", "extension", "provisioning", "shared asset", "compiler"])
    it.live(`rejects a customized ${conflict} before changing anything`, () =>
      E.gen(function* () {
        const tree = yield* legacy;
        if (conflict === "patch") tree.write("patches/keenko-workos-authkit-0.2.10.patch", "custom");
        if (conflict === "mapping")
          updateJson<PackageJson>(tree, "package.json", (m) => ({
            ...m,
            patchedDependencies: { "@convex-dev/workos-authkit@0.2.10": "custom.patch" },
          }));
        if (conflict === "extension")
          updateJson<PackageJson>(tree, "package.json", (m) => ({
            ...m,
            packageExtensions: { [convexAuthExtensionKey]: { dependencies: { vite: "custom" } } },
          }));
        if (conflict === "provisioning")
          updateJson<{ authKit?: object }>(tree, "convex.json", (m) => ({ ...m, authKit: { dev: { custom: true } } }));
        if (conflict === "shared asset")
          updateJson<PackageJson>(tree, "package.json", (m) => ({
            ...m,
            patchedDependencies: { "consumer@1": "patches/keenko-workos-authkit-0.2.10.patch" },
          }));
        if (conflict === "compiler")
          updateJson<{ compilerOptions?: object }>(tree, "packages/backend/tsconfig.json", (m) => ({
            ...m,
            compilerOptions: { allowImportingTsExtensions: false },
          }));
        const before = tree.listChanges();
        expect(() => migrate(tree)).toThrow(/KEE-67/u);
        expect(tree.listChanges()).toEqual(before);
      })
    );
});
