/* oxlint-disable effect/noNewError, effect/noThrowStatement, effect/noNullish -- Native Nx reports malformed supported manifests before mutation. */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { formatFiles, readJson, writeJson, type Tree } from "@nx/devkit";
import { Schema as S } from "effect";
import { FsTree } from "nx/src/generators/tree";

import { convexAuthExtensions } from "../compatibility/convex-auth.js";
import type { PackageJson } from "../generators/helpers.js";
import { webDependencies, webDevDependencies } from "../generators/preset/helpers/apps-web.js";
import {
  dependencies as backendDependencies,
  devDependencies as backendDevDependencies,
} from "../generators/preset/helpers/packages-backend.js";
import { dependencies as sharedDependencies } from "../generators/preset/helpers/packages-shared.js";
import { dependencies as uiDependencies, devDependencies as uiDevDependencies } from "../generators/preset/helpers/packages-ui.js";
import { devDependencies as rootDevDependencies } from "../generators/preset/preset.js";
import { packageVersions, runtimeVersions } from "../generators/versions.js";

const retiredBackendDependencies = ["@convex-dev/workos-authkit", "@workos-inc/authkit-react", "@workos-inc/node"];
const retiredAppDependencies = ["@workos/authkit-tanstack-react-start"];
const patchKey = "@convex-dev/workos-authkit@0.2.10";
const patchPath = "patches/keenko-workos-authkit-0.2.10.patch";
const patchHash = "d770d3daaaa5e666602fd53a2d104a23e8c35edada8873f1716d3d348e0a4c46";

const sections = ["dependencies", "devDependencies"] as const;
const sManifest = S.Struct({
  dependencies: S.optionalKey(S.Record(S.String, S.String)),
  devDependencies: S.optionalKey(S.Record(S.String, S.String)),
});
const sClassification = S.Struct({ nx: S.optionalKey(S.Struct({ tags: S.optionalKey(S.Array(S.String)) })) });

// Current target-package preset maps own the managed slots.
export default function managedDependencies(tree: Tree) {
  const retirement = prepareRetirement(tree);
  const surfaces = new Map([
    ["package.json", { dependencies: {}, devDependencies: rootDevDependencies }],
    ["packages/backend/package.json", { dependencies: backendDependencies, devDependencies: backendDevDependencies }],
    [
      "packages/ui/package.json",
      {
        dependencies: { ...uiDependencies, react: packageVersions.react, "react-dom": packageVersions["react-dom"] },
        devDependencies: uiDevDependencies,
      },
    ],
    ["packages/shared/package.json", { dependencies: sharedDependencies, devDependencies: {} }],
  ]);
  for (const path of applications(tree)) surfaces.set(path, { dependencies: webDependencies, devDependencies: webDevDependencies });
  const writes = new Map<string, PackageJson>();
  for (const [path, slots] of surfaces) {
    if (!tree.exists(path)) throw new Error(`Keenko dependency migration requires the supported manifest: ${path}`);
    const previous = readJson<PackageJson>(tree, path);
    const manifest = path === "package.json" ? retirement.root : readJson<PackageJson>(tree, path);
    S.decodeSync(sManifest)(manifest);
    converge(manifest, slots);
    if (path === "packages/backend/package.json") retireDependencies(manifest, retiredBackendDependencies);
    else if (path.startsWith("apps/")) retireDependencies(manifest, retiredAppDependencies);
    if (!isDeepStrictEqual(previous, manifest)) writes.set(path, manifest);
  }
  if (
    writes.size === 0 &&
    !retirement.deletePatch &&
    retirement.convexConfig === undefined &&
    retirement.backendCompiler === undefined &&
    retirement.workflow === undefined
  )
    return;
  return applyWrites(tree, writes, retirement);
}

function prepareRetirement(tree: Tree) {
  const sRoot = S.Struct({
    patchedDependencies: S.optionalKey(S.Record(S.String, S.String)),
    packageExtensions: S.optionalKey(S.Record(S.String, S.Unknown)),
  });
  const previous = readJson<PackageJson & typeof sRoot.Type>(tree, "package.json");
  S.decodeSync(sRoot)(previous);
  const root = {
    ...previous,
    packageExtensions: convexAuthExtensions(previous.packageExtensions),
    packageManager: `bun@${runtimeVersions.bun}`,
    engines: { ...previous.engines, bun: runtimeVersions.bunRange },
  };
  const mapping = root.patchedDependencies?.[patchKey];
  const patch = tree.read(patchPath);
  if (Object.entries(root.patchedDependencies ?? {}).some(([key, value]) => key !== patchKey && value === patchPath))
    throw new Error(
      "KEE-67 cannot retire an AuthKit patch asset referenced by another consumer-owned patch. Reconcile the shared asset before migrating."
    );
  if (
    (mapping !== undefined && mapping !== patchPath) ||
    (patch !== null && createHash("sha256").update(patch).digest("hex") !== patchHash)
  )
    throw new Error("KEE-67 cannot retire a consumer-customized AuthKit patch. Reconcile it explicitly before rerunning migrations.");
  if (root.patchedDependencies !== undefined) Reflect.deleteProperty(root.patchedDependencies, patchKey);
  return {
    root,
    deletePatch: patch !== null,
    convexConfig: retiredProvisioning(tree),
    backendCompiler: backendTestCompiler(tree),
    workflow: updatedBunWorkflow(tree),
  };
}

function retiredProvisioning(tree: Tree) {
  if (!tree.exists("convex.json")) return;
  const config = readJson<{ authKit?: unknown }>(tree, "convex.json");
  if (config.authKit === undefined) return;
  const legacyAuthKit = {
    dev: {
      configure: {
        appHomepageUrl: "http://localhost:3210",
        corsOrigins: ["http://localhost:3210"],
        redirectUris: ["http://localhost:3210/api/auth/callback"],
      },
      // These are literal placeholders from the published 1.0.7 generated configuration.
      // eslint-disable no-template-curly-in-string -- Preserve the exact literal environment placeholders generated by 1.0.7.
      localEnvVars: {
        WORKOS_API_KEY: "${authEnv.WORKOS_API_KEY}",
        WORKOS_CLIENT_ID: "${authEnv.WORKOS_CLIENT_ID}",
        WORKOS_REDIRECT_URI: "http://localhost:3210/api/auth/callback",
      },
      // eslint-enable no-template-curly-in-string
    },
  };
  if (!isDeepStrictEqual(config.authKit, legacyAuthKit))
    throw new Error("KEE-67 cannot remove customized convex.json authKit provisioning. Reconcile it explicitly before migrating.");
  Reflect.deleteProperty(config, "authKit");
  return config;
}

function backendTestCompiler(tree: Tree) {
  const path = "packages/backend/tsconfig.json";
  if (!tree.exists(path)) return;
  const schema = S.Struct({ compilerOptions: S.optionalKey(S.Struct({ allowImportingTsExtensions: S.optionalKey(S.Boolean) })) });
  const config = readJson<typeof schema.Type>(tree, path);
  S.decodeSync(schema)(config);
  if (config.compilerOptions?.allowImportingTsExtensions === false)
    throw new Error(
      "KEE-67 requires allowImportingTsExtensions for the official TypeScript test exports. Reconcile the explicit backend compiler override before migrating."
    );
  if (config.compilerOptions?.allowImportingTsExtensions === true) return;
  return { ...config, compilerOptions: { ...config.compilerOptions, allowImportingTsExtensions: true } };
}

function updatedBunWorkflow(tree: Tree) {
  const content = tree.read(".github/workflows/check.yml", "utf-8");
  if (content === null) return;
  const updated = content.replace(/^(?<indent>\s*)bun-version: "1\.4\.3"$/mu, `$<indent>bun-version: "${runtimeVersions.bun}"`);
  return updated === content ? undefined : updated;
}

function applyWrites(tree: Tree, writes: Map<string, PackageJson>, retirement: ReturnType<typeof prepareRetirement>) {
  const staged = new FsTree(tree.root, false);
  for (const change of tree.listChanges())
    if (change.type === "DELETE") staged.delete(change.path);
    else if (change.content !== null) staged.write(change.path, change.content, change.options);
  for (const [path, manifest] of writes) writeJson(staged, path, manifest);
  const paths = [...writes.keys()];
  if (retirement.convexConfig !== undefined) {
    writeJson(staged, "convex.json", retirement.convexConfig);
    paths.push("convex.json");
  }
  if (retirement.backendCompiler !== undefined) {
    writeJson(staged, "packages/backend/tsconfig.json", retirement.backendCompiler);
    paths.push("packages/backend/tsconfig.json");
  }
  if (retirement.workflow !== undefined) {
    staged.write(".github/workflows/check.yml", retirement.workflow);
    paths.push(".github/workflows/check.yml");
  }
  return formatFiles(staged, { sortRootTsconfigPaths: false }).then(() => {
    if (retirement.deletePatch) tree.delete(patchPath);
    for (const path of paths) {
      const content = staged.read(path);
      if (content !== null) tree.write(path, content);
    }
    return null;
  });
}

function applications(tree: Tree) {
  const paths: string[] = [];
  for (const app of tree.children("apps").toSorted()) {
    const path = `apps/${app}/package.json`;
    if (!tree.exists(path)) continue;
    const { nx } = S.decodeUnknownSync(sClassification)(readJson<{ nx?: unknown }>(tree, path));
    if (nx?.tags?.includes("type:app") !== true) continue;
    if (nx.tags.filter((tag) => tag.startsWith("type:")).length !== 1)
      throw new Error(`Keenko dependency migration requires unambiguous application classification: ${path}#nx.tags`);
    paths.push(path);
  }
  if (paths.length === 0) throw new Error("Keenko dependency migration requires a classified apps/* application");
  return paths;
}

function converge(manifest: PackageJson, slots: DependencySlots) {
  let changed = false;
  for (const section of sections) {
    const opposite = section === "dependencies" ? "devDependencies" : "dependencies";
    for (const [name, version] of Object.entries(slots[section])) {
      if (manifest[section]?.[name] === version && !Object.hasOwn(manifest[opposite] ?? {}, name)) continue;
      if (manifest[opposite]) Reflect.deleteProperty(manifest[opposite], name);
      manifest[section] ??= {};
      manifest[section][name] = version;
      changed = true;
    }
  }
  return changed;
}
interface DependencySlots {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

function retireDependencies(manifest: PackageJson, retiredDependencies: readonly string[]) {
  let changed = false;
  for (const section of sections)
    for (const name of retiredDependencies)
      if (manifest[section] && Object.hasOwn(manifest[section], name)) {
        Reflect.deleteProperty(manifest[section], name);
        changed = true;
      }
  return changed;
}
