import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { parseJson, readJsonFile, serializeJson } from "@nx/devkit";
import { Clock, Console, Effect as E, FileSystem, Option as O, Path, Schema as S } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { parse as parseToml } from "smol-toml";

import { packageVersions } from "../src/generators/versions.js";

const { version: supportedSource, platformNodeShared: sourceNodeShared } = readJsonFile<{
  version: string;
  platformNodeShared: string;
}>("tests/fixtures/upgrade-source.json");

class ProductFailure extends S.TaggedError<ProductFailure>()("ProductFailure", { message: S.String }) {}

const sPackageSource = S.Union([S.TaggedStruct("local", {}), S.TaggedStruct("published", { preset: S.String, version: S.String })]).pipe(
  S.toTaggedUnion("_tag")
);
type PackageSource = S.Schema.Type<typeof sPackageSource>;
interface Verification {
  readonly guidanceOnly?: boolean;
  readonly shadcnCompatibility: boolean;
  readonly source: PackageSource;
}

const withoutBackendWorkOSEnv = ["-u", "WORKOS_API_KEY", "-u", "WORKOS_CLIENT_ID", "-u", "WORKOS_WEBHOOK_SECRET"];
const dependencySections: readonly ("dependencies" | "devDependencies")[] = ["dependencies", "devDependencies"];

const exactSemver =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+(?:[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

const parseVerification = E.fn("product.parseVerification")(function* (args: readonly string[]) {
  if (args.length === 1 && args[0] === "--guidance")
    return { guidanceOnly: true, shadcnCompatibility: false, source: { _tag: "local" } } satisfies Verification;
  if (args.length === 0) return { shadcnCompatibility: false, source: { _tag: "local" } } satisfies Verification;
  if (args.length === 1 && args[0] === "--shadcn") return { shadcnCompatibility: true, source: { _tag: "local" } } satisfies Verification;
  const publishedExactArgs = S.decodeUnknownOption(S.Tuple([S.Literal("--published"), S.String]))(args);

  if (O.isSome(publishedExactArgs) && exactSemver.test(publishedExactArgs.value[1])) {
    const [, version] = publishedExactArgs.value;

    return {
      shadcnCompatibility: false,
      source: {
        _tag: "published",
        preset: `keenko@${version}`,
        version,
      },
    } satisfies Verification;
  }

  const publishedSelectorArgs = S.decodeUnknownOption(S.Tuple([S.Literal("--published"), S.String, S.String]))(args);

  if (O.isSome(publishedSelectorArgs) && exactSemver.test(publishedSelectorArgs.value[1])) {
    const [, version, preset] = publishedSelectorArgs.value;

    return {
      shadcnCompatibility: false,
      source: {
        _tag: "published",
        preset,
        version,
      },
    } satisfies Verification;
  }

  return yield* new ProductFailure({
    message: "Usage: bun run test:product OR bun run test:published -- <exact-version> [preset] OR bun run test:shadcn",
  });
});

const assert = E.fn("product.assert")(function* (condition: boolean, message: string) {
  if (!condition) {
    yield* Console.error(message);
    return yield* new ProductFailure({ message });
  }
});

const startPhase = E.fn("product.startPhase")(function* (name: string) {
  yield* Console.log(`Product verification phase: ${name}`);
  return yield* Clock.currentTimeMillis;
});

const completePhase = E.fn("product.completePhase")(function* (name: string, startedAt: number) {
  const completedAt = yield* Clock.currentTimeMillis;
  yield* Console.log(`Product verification phase completed: ${name} (${completedAt - startedAt}ms)`);
});

const command = E.fn("product.command")(
  function* (
    cwd: string,
    env: Record<string, string>,
    executable: string,
    args: readonly string[],
    expected: "success" | "failure" = "success"
  ) {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const outputFile = yield* fs.makeTempFileScoped({ prefix: "keenko-product-output-" });
    const child = yield* spawner.spawn(
      ChildProcess.make(
        "/bin/sh",
        ["-c", 'output=$1; shift; exec "$@" >"$output" 2>&1', "keenko-product-command", outputFile, executable, ...args],
        {
          cwd,
          env,
          extendEnv: true,
          forceKillAfter: "5 seconds",
        }
      )
    );
    const exitCode = yield* child.exitCode;
    const output = yield* fs.readFileString(outputFile);
    yield* assert(
      expected === "failure" ? exitCode !== 0 : exitCode === 0,
      `${executable} ${args.join(" ")} exited ${exitCode} in ${cwd}\n${output.slice(-16_000)}`
    );
    return output;
  },
  E.scoped,
  E.timeout("10 minutes")
);

const sVersionPackage = S.fromJsonString(S.Struct({ version: S.String }));
const sDependenciesPackage = S.fromJsonString(S.Struct({ dependencies: S.Record(S.String, S.String) }));
const sManifest = S.fromJsonString(S.Record(S.String, S.Unknown));
const sDependencySections = S.fromJsonString(
  S.Struct({
    dependencies: S.optionalKey(S.Record(S.String, S.String)),
    devDependencies: S.optionalKey(S.Record(S.String, S.String)),
  })
);
const sDependencyBaseline = S.fromJsonString(
  S.Record(S.String, S.Struct({ dependencies: S.Record(S.String, S.String), devDependencies: S.Record(S.String, S.String) }))
);

const sVitestReport = S.fromJsonString(
  S.Struct({
    numPassedTests: S.Finite,
    numTotalTests: S.Finite,
    testResults: S.Array(S.Struct({ assertionResults: S.Array(S.Struct({ fullName: S.String })), name: S.String })),
  })
);

type DependencyBaseline = S.Schema.Type<typeof sDependencyBaseline>;
type DependencySections = S.Schema.Type<typeof sDependencySections>;

const verifyFreshNxCohort = E.fn("product.verifyFreshNxCohort")(function* (workspace: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(path.join(workspace, "package.json")));
  for (const [name, version] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }))
    if (name === "nx" || name.startsWith("@nx/"))
      yield* assert(version === manifest.devDependencies?.nx, `Fresh ${name} manifest must align with Nx`);
});

const roleBaseline = (roles: DependencyBaseline, applications: readonly string[]): DependencyBaseline => ({
  ...Object.fromEntries(applications.map((application) => [`apps/${application}/package.json`, roles.application])),
  "package.json": roles.root,
  "packages/backend/package.json": roles.backend,
  "packages/shared/package.json": roles.shared,
  "packages/ui/package.json": roles.ui,
});

const verifySlotCount = E.fn("product.verifySlotCount")(function* (target: DependencyBaseline, applicationCount: number) {
  const count = Object.values(target).reduce(
    (sum, slots) => sum + Object.values(slots).reduce((n, entries) => n + Object.keys(entries).length, 0),
    0
  );
  yield* assert(count === 17 + 32 * applicationCount + 11 + 14 + 1, `Unexpected managed slot count: ${count}`);
  yield* Console.log(`Managed dependency proof: ${applicationCount} application(s), ${count} slot instances.`);
});

const retiredSlot = (relative: string, name: string) =>
  (relative === "packages/backend/package.json" &&
    ["@convex-dev/workos-authkit", "@workos-inc/authkit-react", "@workos-inc/node"].includes(name)) ||
  (relative.startsWith("apps/") && name === "@workos/authkit-tanstack-react-start");

const verifyPublicSsr = E.fn("product.verifyPublicSsr")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const probe = yield* fs.readFileString(yield* path.fromFileUrl(new URL("fixtures/public-ssr.mjs.template", import.meta.url)));
  yield* command(workspace, env, "node", ["--input-type=module", "--eval", probe]);
  yield* Console.log("Built public SSR and client session-loading boundary passed without credentials.");
});

const verifyForeignSlots = E.fn("product.verifyForeignSlots")(function* (
  relative: string,
  actual: DependencySections,
  slots: DependencyBaseline[string],
  before: DependencySections
) {
  for (const section of dependencySections)
    for (const [name, version] of Object.entries(before[section] ?? {})) {
      if (Object.hasOwn(slots.dependencies, name) || Object.hasOwn(slots.devDependencies, name) || name === "keenko") continue;
      yield* retiredSlot(relative, name)
        ? assert(!Object.hasOwn(actual[section] ?? {}, name), `Retired slot remains: ${relative}#${section}.${name}`)
        : assert(actual[section]?.[name] === version, `Dependency owner mismatch: ${relative}#${section}.${name}`);
    }
});

const verifyDependencySlots = E.fn("product.verifyDependencySlots")(function* (
  workspace: string,
  target: DependencyBaseline,
  before: ReadonlyMap<string, DependencySections> = new Map()
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [relative, slots] of Object.entries(target)) {
    const actual = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(path.join(workspace, relative)));
    for (const section of dependencySections) {
      const opposite = section === "dependencies" ? "devDependencies" : "dependencies";
      for (const [name, version] of Object.entries(slots[section]))
        yield* assert(
          actual[section]?.[name] === version && !Object.hasOwn(actual[opposite] ?? {}, name),
          `Slot did not converge: ${relative}#${section}.${name}`
        );
    }
    yield* verifyForeignSlots(relative, actual, slots, before.get(relative) ?? {});
  }
});

const verifyInstalledSlots = E.fn("product.verifyInstalledSlots")(function* (
  workspace: string,
  target: DependencyBaseline,
  lockSource: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = parseJson<{ workspaces: Record<string, DependencySections> }>(lockSource);
  for (const [relative, slots] of Object.entries(target)) {
    const directory = path.dirname(relative);
    const lockWorkspace = directory === "." ? "" : directory;
    for (const section of dependencySections)
      for (const [name, specification] of Object.entries(slots[section])) {
        yield* assert(
          lock.workspaces[lockWorkspace]?.[section]?.[name] === specification,
          `Lockfile workspace slot differs: ${relative}#${section}.${name}`
        );
        const nested = path.join(workspace, directory, "node_modules", name, "package.json");
        const installedPath = (yield* fs.exists(nested)) ? nested : path.join(workspace, "node_modules", name, "package.json");
        const actual = yield* S.decodeEffect(sVersionPackage)(yield* fs.readFileString(installedPath));
        const version = specification.startsWith("npm:") ? specification.slice(specification.lastIndexOf("@") + 1) : specification;
        yield* assert(
          actual.version === version,
          `Installed package differs: ${relative}#${section}.${name}, expected ${version}, got ${actual.version}`
        );
      }
  }
});

const createWorkspace = E.fn("product.createWorkspace")(function* (
  temporary: string,
  env: Record<string, string>,
  identity: string,
  preset: string,
  bootstrapVersion: string
) {
  return yield* command(temporary, env, "env", [
    ...withoutBackendWorkOSEnv,
    "bunx",
    `create-nx-workspace@${bootstrapVersion}`,
    identity,
    `--preset=${preset}`,
    "--packageManager=bun",
    "--nxCloud=skip",
    "--interactive=false",
    "--trustThirdPartyPreset",
    "--verbose",
  ]);
});

const verifyPackedRuntime = E.fn("product.verifyPackedRuntime")(function* (
  tarball: string,
  temporary: string,
  env: Readonly<Record<string, string>>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = path.join(temporary, "packed-runtime");
  yield* fs.makeDirectory(workspace);
  yield* fs.writeFileString(path.join(workspace, "package.json"), serializeJson({ private: true, dependencies: { keenko: tarball } }));
  yield* fs.writeFileString(path.join(workspace, "bunfig.toml"), '[install]\nlinker = "isolated"\nhoist = false\n');
  const npmrc = path.join(workspace, ".npmrc");
  yield* fs.writeFileString(npmrc, "registry=https://registry.npmjs.org\n");
  const publicEnv = {
    ...env,
    BUN_CONFIG_REGISTRY: "https://registry.npmjs.org",
    BUN_INSTALL_CACHE_DIR: path.join(workspace, "bun-cache"),
    NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
    NPM_CONFIG_USERCONFIG: npmrc,
  };
  yield* command(workspace, publicEnv, "bun", ["install", "--ignore-scripts"]);
  const probe = yield* fs.readFileString(yield* path.fromFileUrl(new URL("fixtures/packed-runtime.mjs.template", import.meta.url)));
  yield* command(workspace, publicEnv, "node", ["--input-type=module", "--eval", probe, workspace]);
  yield* Console.log(
    "Packed runtime cold install passed against public npm: plugin import, exact shared runtime and Effect peer resolution."
  );
});

const preparePackageSource = E.fn("product.preparePackageSource")(function* (
  source: PackageSource,
  repository: string,
  temporary: string,
  env: Readonly<Record<string, string>>,
  forwardUpgrade: boolean
) {
  if (source._tag === "published") {
    yield* Console.log(`Keenko published product test version: ${source.version}`);
    return {
      bootstrapEnv: env,
      localLicense: O.none<string>(),
      packageVersion: source.version,
      releasedWorkspaces: [] satisfies readonly ReleasedWorkspace[],
    };
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const registry = "http://127.0.0.1:4873";
  const npmrc = path.join(temporary, "npmrc");
  const bunCache = path.join(temporary, "bun-cache");
  yield* fs.writeFileString(npmrc, `registry=${registry}\n//127.0.0.1:4873/:_authToken=secretVerdaccioToken\n`);
  const npmEnv = {
    ...env,
    NPM_CONFIG_CACHE: path.join(temporary, "npm-cache"),
    NPM_CONFIG_REGISTRY: registry,
    NPM_CONFIG_USERCONFIG: npmrc,
  };
  const bootstrapEnv = {
    ...npmEnv,
    BUN_CONFIG_REGISTRY: registry,
    BUN_INSTALL_CACHE_DIR: bunCache,
  };

  // The N-1 fixture uses its released runtime; the candidate also gets a public-registry cold install.
  const config = path.join(temporary, "verdaccio.yml");
  const localPackages = forwardUpgrade ? ["keenko", "@effect/platform-node-shared"] : ["keenko"];
  const localRules = localPackages.map((name) => `  "${name}":\n    access: $all\n    publish: $all\n    unpublish: $all\n`).join("");
  yield* fs.writeFileString(
    config,
    (yield* fs.readFileString(path.join(repository, ".verdaccio/config.yml"))).replace("packages:\n", `packages:\n${localRules}`)
  );

  yield* spawner.spawn(
    ChildProcess.make(
      "bun",
      [
        "x",
        "nx",
        "run",
        "keenko:local-registry",
        `--config=${path.relative(repository, config)}`,
        `--storage=${path.join(temporary, "registry-storage")}`,
      ],
      {
        cwd: repository,
        env: npmEnv,
        extendEnv: true,
        forceKillAfter: "5 seconds",
        stderr: "inherit",
        stdout: "inherit",
      }
    )
  );

  const releasedWorkspaces: ReleasedWorkspace[] = [];
  if (forwardUpgrade) {
    const archives = path.join(temporary, "released-archives");
    yield* fs.makeDirectory(archives);
    const publicEnv = {
      ...env,
      NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
      NPM_CONFIG_USERCONFIG: path.join(temporary, "public-npmrc"),
    };
    yield* fs.writeFileString(publicEnv.NPM_CONFIG_USERCONFIG, "registry=https://registry.npmjs.org\n");
    const sourceStartedAt = yield* startPhase(`published ${supportedSource} source setup`);
    for (const [name, version] of [
      ["keenko", supportedSource],
      ["@effect/platform-node-shared", sourceNodeShared],
    ]) {
      yield* command(temporary, publicEnv, "npm", ["pack", `${name}@${version}`, "--pack-destination", archives, "--ignore-scripts"]);
      yield* command(temporary, npmEnv, "npm", [
        "publish",
        path.join(archives, `${name.replaceAll("@", "").replaceAll("/", "-")}-${version}.tgz`),
        "--ignore-scripts",
        "--provenance=false",
        "--access",
        "public",
        "--tag",
        "source",
        "--loglevel=error",
      ]);
    }
    const archive = path.join(archives, `keenko-${supportedSource}.tgz`);
    const sourceArtifact = path.join(temporary, "source-artifact");
    yield* fs.makeDirectory(sourceArtifact);
    yield* command(temporary, publicEnv, "tar", ["-xzf", archive, "-C", sourceArtifact]);
    const sourceManifest = yield* S.decodeEffect(sDependencySections)(
      yield* fs.readFileString(path.join(sourceArtifact, "package/package.json"))
    );
    const bootstrapVersion = yield* S.decodeUnknownEffect(S.String)(sourceManifest.dependencies?.["@nx/devkit"]);
    yield* assert(exactSemver.test(bootstrapVersion), "Published source has no exact Nx bootstrap cohort");
    const identity = "upgrade-stable";
    yield* createWorkspace(
      temporary,
      { ...bootstrapEnv, BUN_INSTALL_CACHE_DIR: path.join(temporary, "published-source-bun-cache") },
      identity,
      `keenko@${supportedSource}`,
      bootstrapVersion
    );
    const stableWorkspace = path.join(temporary, identity);
    releasedWorkspaces.push({ workspace: stableWorkspace, version: supportedSource });
    yield* completePhase(`published ${supportedSource} source setup`, sourceStartedAt);
  }

  if (forwardUpgrade) {
    const runtimeArchives = path.join(temporary, "candidate-runtime-archives");
    yield* fs.makeDirectory(runtimeArchives);
    yield* command(
      temporary,
      { ...env, NPM_CONFIG_REGISTRY: "https://registry.npmjs.org", NPM_CONFIG_USERCONFIG: path.join(temporary, "public-npmrc") },
      "npm",
      [
        "pack",
        `@effect/platform-node-shared@${packageVersions["@effect/platform-node-shared"]}`,
        "--pack-destination",
        runtimeArchives,
        "--ignore-scripts",
      ]
    );
    yield* command(temporary, npmEnv, "npm", [
      "publish",
      path.join(runtimeArchives, `effect-platform-node-shared-${packageVersions["@effect/platform-node-shared"]}.tgz`),
      "--ignore-scripts",
      "--provenance=false",
      "--access",
      "public",
      "--loglevel=error",
    ]);
  }

  yield* command(repository, env, "bun", ["run", "build"]);
  const packed = path.join(temporary, "packed");
  yield* fs.makeDirectory(packed);
  yield* command(repository, env, "bun", ["pm", "pack", "--destination", packed]);

  const localPackage = yield* S.decodeEffect(sVersionPackage)(yield* fs.readFileString(path.join(repository, "package.json")));
  const tarball = path.join(packed, `keenko-${localPackage.version}.tgz`);
  yield* assert(yield* fs.exists(tarball), `Packed Keenko artifact is missing: ${tarball}`);
  yield* verifyPackedRuntime(tarball, temporary, env);

  const runId = `run-${path.basename(temporary).replaceAll(/[^0-9A-Za-z-]/gu, "-")}`;
  const rcVersionPattern = /to get new version (?<version>\d+\.\d+\.\d+-rc\.\d+)/u;
  let releaseOutput = yield* command(repository, env, "bun", ["x", "nx", "release", "version", "--preid", "rc", "--dry-run"]);
  // After stable promotion consumes the plans, ask Nx for a disposable next RC.
  // This dry run changes only the temporary archive label, never repository release state.
  if (!rcVersionPattern.test(releaseOutput) && !localPackage.version.includes("-"))
    releaseOutput = yield* command(repository, env, "bun", ["x", "nx", "release", "version", "prerelease", "--preid", "rc", "--dry-run"]);
  const nextRc = rcVersionPattern.exec(releaseOutput)?.groups?.version;
  const candidateRc = nextRc ?? localPackage.version;
  yield* assert(
    exactSemver.test(candidateRc) && candidateRc.includes("-rc."),
    `Nx Release did not resolve a candidate RC: ${releaseOutput}`
  );
  const packageVersion = `${candidateRc}-product.${runId}`;
  const repack = path.join(temporary, "repack");
  yield* fs.makeDirectory(repack);
  yield* command(temporary, env, "tar", ["-xzf", tarball, "-C", repack]);
  const packedManifestPath = path.join(repack, "package/package.json");
  const packedManifest = yield* S.decodeEffect(sManifest)(yield* fs.readFileString(packedManifestPath));
  yield* fs.writeFileString(packedManifestPath, yield* S.encodeEffect(sManifest)({ ...packedManifest, version: packageVersion }));
  const testTarball = path.join(packed, `keenko-${packageVersion}.tgz`);
  yield* command(temporary, env, "tar", ["-czf", testTarball, "-C", repack, "package"]);
  yield* Console.log(`Keenko local product test version: ${packageVersion}`);

  const shadcnFixturePackage = path.join(temporary, "shadcn-fixture-package");
  yield* fs.makeDirectory(shadcnFixturePackage);
  yield* fs.writeFileString(
    path.join(shadcnFixturePackage, "package.json"),
    yield* S.encodeEffect(sManifest)({
      exports: "./index.js",
      name: "keenko-shadcn-fixture",
      type: "module",
      version: packageVersion,
    })
  );
  yield* fs.writeFileString(path.join(shadcnFixturePackage, "index.js"), 'export const marker = "installed";\n');
  yield* command(shadcnFixturePackage, npmEnv, "npm", [
    "publish",
    "--registry",
    registry,
    "--ignore-scripts",
    "--access",
    "public",
    "--tag",
    "latest",
    "--loglevel=error",
  ]);

  yield* command(temporary, npmEnv, "npm", [
    "publish",
    testTarball,
    "--registry",
    registry,
    "--ignore-scripts",
    "--access",
    "public",
    "--tag",
    "latest",
    "--loglevel=error",
  ]);

  const bootstrapPrime = path.join(temporary, "bootstrap-prime");
  yield* fs.makeDirectory(bootstrapPrime);
  yield* fs.writeFileString(
    path.join(bootstrapPrime, "package.json"),
    yield* S.encodeEffect(sManifest)({ dependencies: { "create-nx-workspace": "23.3.0" }, private: true })
  );
  yield* command(bootstrapPrime, bootstrapEnv, "bun", ["install", "--ignore-scripts"]);

  return {
    bootstrapEnv,
    localLicense: O.some(yield* fs.readFileString(path.join(repository, "src/generators/sync/files/skills/grilling/LICENSE"))),
    packageVersion,
    releasedWorkspaces,
  };
});

const verifyBackendTestOwnership = E.fn("product.verifyBackendTestOwnership")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backend = path.join(workspace, "packages/backend");
  const dependency = path.join(backend, "node_modules/@convex-dev/auth");
  yield* assert(
    path.relative(yield* fs.realPath(workspace), yield* fs.realPath(dependency)).split(path.sep)[0] !== "..",
    "Backend dependency resolved outside the canonical isolated workspace"
  );
  const dependencySentinel = path.join(dependency, "keenko-excluded.test.ts");
  yield* fs.writeFileString(dependencySentinel, 'throw new Error("Dependency tests must not be discovered");\n');
  const nodeTest = path.join(backend, "keenko-node-ownership.test.ts");
  const integrationTest = path.join(backend, "test/keenko-integration-ownership.test.ts");
  const generatedTest = path.join(backend, "convex/keenko-generated-ownership.test.ts");
  const report = yield* fs.makeTempFileScoped({ prefix: "keenko-backend-test-ownership-" });
  yield* fs.makeDirectory(path.dirname(integrationTest), { recursive: true });
  yield* fs.writeFileString(
    nodeTest,
    'import { expect, test } from "vitest"; test("authored Node ownership", () => { expect(typeof EdgeRuntime).toBe("undefined"); });\n'
  );
  yield* fs.writeFileString(
    integrationTest,
    'import { expect, test } from "vitest"; test("authored integration ownership", () => { expect(typeof EdgeRuntime).toBe("string"); });\n'
  );
  yield* fs.writeFileString(generatedTest, 'throw new Error("Generated convex tests must not run");\n');
  yield* E.gen(function* () {
    yield* command(backend, env, "bun", ["x", "vitest", "run", "--reporter=json", `--outputFile=${report}`]);
    const result = yield* S.decodeEffect(sVitestReport)(yield* fs.readFileString(report));
    yield* assert(
      result.numTotalTests === 5 && result.numPassedTests === 5 && result.testResults.length === 3,
      "Backend verification discovered tests outside the two authored ownership fixtures"
    );
    yield* assert(
      result.testResults
        .flatMap((file) => file.assertionResults.map((test) => test.fullName))
        .toSorted()
        .join("|") ===
        "anonymous and unknown sessions cannot call the protected backend directly|authored Node ownership|authored integration ownership|sign-out revokes previously valid sessions and backend access|the application creates distinct users without merging provider identities by email",
      "Backend authored fixtures did not run exactly once in their intended environments"
    );
    yield* Console.log(
      `Backend ownership passed in ${workspace}: one Node test, one Edge Runtime test; dependency-owned sentinel excluded.`
    );
  }).pipe(
    E.ensuring(
      E.forEach([nodeTest, integrationTest, generatedTest, dependencySentinel], (file) => fs.remove(file, { force: true }), {
        discard: true,
      }).pipe(E.orDie)
    )
  );
});

const verifyConfectTuple = E.fn("product.verifyConfectTuple")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backend = path.join(workspace, "packages/backend");
  const fixture = yield* path.fromFileUrl(new URL("fixtures/confect-compatibility", import.meta.url));
  const files = ["tables/compatibilityRows.ts", "tables/compatibilitySettings.ts", "compatibility.spec.ts", "compatibility.impl.ts"];
  for (const relative of files) {
    const target = path.join(backend, "confect", relative);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, yield* fs.readFileString(path.join(fixture, `${relative}.template`)));
  }
  const testFile = path.join(backend, "test/keenko-confect.test.ts");
  yield* fs.makeDirectory(path.dirname(testFile), { recursive: true });
  yield* fs.writeFileString(testFile, yield* fs.readFileString(path.join(fixture, "contract.test.ts.template")));
  const conventionFiles = [
    "features/compatibility.ts",
    "features/compatibility-publishing.ts",
    "data/compatibility.ts",
    "domain/foo.ts",
    "errors/foo.ts",
    "errors/compatibility.ts",
  ];
  const docs = path.join(workspace, ".keenko/docs/conventions");
  const validation = yield* fs.readFileString(path.join(docs, "validation.md"));
  const topology = yield* fs.readFileString(path.join(docs, "backend-file-topology.md"));
  const errorExample = validation.split("```ts\n")[1]?.split("\n```")[0] ?? "";
  const domainExample = topology.split("This complete pure-domain example")[1]?.split("```ts\n")[1]?.split("\n```")[0] ?? "";
  yield* assert(errorExample !== "" && domainExample !== "", "Backend convention examples must be present");
  for (const [relative, content] of [
    ["features/compatibility.ts", yield* fs.readFileString(path.join(fixture, "feature.ts.template"))],
    ["features/compatibility-publishing.ts", yield* fs.readFileString(path.join(fixture, "publish.ts.template"))],
    ["data/compatibility.ts", yield* fs.readFileString(path.join(fixture, "data.ts.template"))],
    ["domain/foo.ts", domainExample],
    ["errors/foo.ts", errorExample],
    ["errors/compatibility.ts", yield* fs.readFileString(path.join(fixture, "errors.ts.template"))],
  ]) {
    const target = path.join(backend, relative);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, `${content}\n`);
  }
  const dataSource = yield* fs.readFileString(path.join(backend, "data/compatibility.ts"));
  yield* assert(!dataSource.includes("../features/"), "Optional data fixture depends on features");
  for (const relative of ["features/compatibility.ts", "features/compatibility-publishing.ts"])
    yield* assert(
      (yield* fs.readFileString(path.join(backend, relative))).includes("../data/compatibility"),
      `${relative} does not reuse the optional data module`
    );
  yield* command(workspace, env, "bun", ["run", "codegen"]);
  const helper = (yield* fs.exists(path.join(backend, "data/confect.ts"))) ? "data/confect.ts" : "features/confect.ts";
  yield* command(backend, env, "bun", ["x", "oxlint", ...conventionFiles, helper]);
  yield* command(workspace, env, "bun", ["x", "nx", "run", "backend:typecheck", "--outputStyle=static"]);
  yield* command(backend, env, "bun", ["x", "vitest", "run", "test/keenko-confect.test.ts"]);
  yield* Console.log(
    `Stable Confect compatibility passed in ${workspace}: generated containers, codecs, cardinality, canonical error/domain examples, direct impl/feature persistence, optional data reuse, qualified relation retrieval/domain checks/resource failures without forwarding features, a meaningful publishing action and root rollback.`
  );
  for (const relative of files) yield* fs.remove(path.join(backend, "confect", relative));
  for (const relative of conventionFiles) yield* fs.remove(path.join(backend, relative));
  yield* fs.remove(testFile);
  yield* command(workspace, env, "bun", ["run", "codegen"]);
});

const verifyResolution = E.fn("product.verifyResolution")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const script = yield* fs.readFileString(yield* path.fromFileUrl(new URL("fixtures/product-resolution.mjs.template", import.meta.url)));
  const report = yield* fs.makeTempFileScoped({ prefix: "keenko-product-resolution-" });
  const diagnostics = yield* command(workspace, env, "node", ["--input-type=module", "--eval", script, workspace, report]);
  if (diagnostics.trim()) yield* Console.log(diagnostics.trim());
  const resolution = yield* fs.readFileString(report);
  const compiler = yield* command(workspace, env, "node", ["node_modules/@typescript/native/bin/tsc", "--version"]);
  const manifest = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(path.join(workspace, "package.json")));
  yield* assert(
    compiler.trim() === `Version ${manifest.devDependencies?.["@typescript/native"]?.replace("npm:typescript@", "")}`,
    "Native compiler version disagrees with its selected alias"
  );
  const effect = (yield* command(path.join(workspace, "packages/shared"), env, "bun", [
    "--eval",
    'import { Effect } from "effect"; const version = require("effect/package.json").version; if (version !== require("./package.json").dependencies.effect || Effect.runSync(Effect.succeed("ok")) !== "ok") throw new Error("Stale Bun Effect resolution"); console.log(JSON.stringify({ path: Bun.resolveSync("effect", process.cwd()), version }));',
  ])).trim();
  yield* Console.log(`Product resolution in ${workspace}: ${resolution}; native compiler: ${compiler.trim()}; Bun Effect: ${effect}`);
  return `${resolution}\n${effect}`;
});

const effectTestBody = (name: string) => `import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

it.effect("${name}", () =>
  Effect.succeed("official integration").pipe(Effect.map(value => { expect(value).toBe("official integration"); return value; }))
);

`;

const verifyTestingTuple = E.fn("product.verifyTestingTuple")(function* (
  workspace: string,
  env: Record<string, string>,
  applications: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = new Map<string, string>([
    ["packages/backend/kee-54.test.ts", effectTestBody("KEE-54 backend Node")],
    ["packages/backend/test/kee-54.test.ts", effectTestBody("KEE-54 backend Edge Runtime")],
    ["packages/shared/src/kee-54.test.ts", effectTestBody("KEE-54 shared Node")],
    ...applications.map((application): [string, string] => [
      `apps/${application}/src/kee-54.test.ts`,
      effectTestBody(`KEE-54 ${application} jsdom`),
    ]),
    [
      "packages/ui/src/kee-54.test.ts",
      'import { expect, test } from "vitest";\n\ntest("KEE-54 UI jsdom", () => { expect(document.createElement("div").tagName).toBe("DIV"); });\n',
    ],
  ]);
  for (const [relative, contents] of files) {
    yield* fs.makeDirectory(path.dirname(path.join(workspace, relative)), { recursive: true });
    yield* fs.writeFileString(path.join(workspace, relative), contents);
  }
  const reportName = "keenko-product-testing.json";
  const reports = ["packages/backend", "packages/shared", "packages/ui", ...applications.map((app) => `apps/${app}`)].map(
    (directory) => `${directory}/${reportName}`
  );
  yield* E.gen(function* () {
    yield* command(workspace, env, "bun", ["x", "oxfmt", ...files.keys()]);
    yield* command(workspace, env, "bun", ["x", "oxlint", ...files.keys()]);
    yield* command(workspace, env, "bun", ["run", "test", "--reporter=json", `--outputFile=${reportName}`, "--output-style=static"]);
    const executed: string[] = [];
    for (const report of reports) {
      const result = yield* S.decodeEffect(sVitestReport)(yield* fs.readFileString(path.join(workspace, report)));
      yield* assert(result.numPassedTests === result.numTotalTests, `Root testing failed assertions in ${report}`);
      executed.push(...result.testResults.flatMap((file) => file.assertionResults.map((test) => test.fullName)));
    }
    const expected = ["backend Node", "backend Edge Runtime", "shared Node", "UI jsdom", ...applications.map((app) => `${app} jsdom`)];
    yield* assert(
      executed.toSorted().join("|") ===
        [
          ...expected.map((name) => `KEE-54 ${name}`),
          "anonymous and unknown sessions cannot call the protected backend directly",
          "sign-out revokes previously valid sessions and backend access",
          "the application creates distinct users without merging provider identities by email",
        ]
          .toSorted()
          .join("|"),
      `Root Nx orchestration did not run every authored environment exactly once: ${executed.join(", ")}`
    );
    yield* Console.log(
      "KEE-54 testing proof: official Effect integration, active lint policy, Node, Edge Runtime, web/UI jsdom, shared, and Nx root orchestration passed."
    );
  }).pipe(
    E.ensuring(
      E.forEach([...files.keys(), ...reports], (relative) => fs.remove(path.join(workspace, relative), { force: true }), {
        discard: true,
      }).pipe(E.orDie)
    )
  );
});

const verifyConvexAuthTest = E.fn("product.verifyConvexAuthTest")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backend = path.join(workspace, "packages/backend");
  const fixture = path.join(backend, "test/kee-67");
  yield* fs.makeDirectory(fixture, { recursive: true });
  yield* E.gen(function* () {
    for (const [source, target] of [
      ["convex-auth-test.vitest.ts.template", "convex-auth.test.ts"],
      ["convex-auth-test.types.ts.template", "convex-auth.types.ts"],
    ])
      yield* fs.writeFileString(
        path.join(fixture, target),
        yield* fs.readFileString(yield* path.fromFileUrl(new URL(`fixtures/${source}`, import.meta.url)))
      );
    yield* fs.writeFileString(
      path.join(fixture, "tsconfig.json"),
      serializeJson({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          skipLibCheck: false,
          strict: true,
          target: "ES2023",
          types: [],
          allowImportingTsExtensions: true,
        },
        include: ["convex-auth.types.ts"],
      })
    );
    yield* command(backend, env, "node", ["../../node_modules/@typescript/native/bin/tsc", "--noEmit", "-p", "test/kee-67/tsconfig.json"]);
    yield* command(backend, env, "node", ["../../node_modules/@typescript/native/bin/tsc", "--noEmit", "-p", "tsconfig.json"]);
    const output = yield* command(backend, env, "bun", ["x", "vitest", "run", "--project=integration", "test/kee-67/convex-auth.test.ts"]);
    yield* assert(output.includes("2 passed"), "Convex Auth public test helpers did not execute both default and custom registrations");
    yield* Console.log("Convex Auth test proof: strict declarations, backend typecheck, 2 real component-query tests passed.");
  }).pipe(E.ensuring(fs.remove(fixture, { force: true, recursive: true }).pipe(E.orDie)));
});

const verifyReinstalls = E.fn("product.verifyReinstalls")(function* (
  workspace: string,
  env: Record<string, string>,
  initialResolution: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lockPath = path.join(workspace, "bun.lock");
  const lock = yield* fs.readFileString(lockPath);
  for (const args of [["install", "--frozen-lockfile"], ["install"]]) {
    yield* command(workspace, env, "bun", args);
    yield* assert((yield* fs.readFileString(lockPath)) === lock, `${args.join(" ")} changed the reconciled lockfile`);
    yield* assert((yield* verifyResolution(workspace, env)) === initialResolution, `${args.join(" ")} changed module resolution`);
    yield* verifyConvexAuthTest(workspace, env);
  }
});

const verifyCanonicalGuidance = E.fn("product.verifyCanonicalGuidance")(function* (workspace: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonicalRoot = yield* path.fromFileUrl(new URL("../src/generators/sync/files/", import.meta.url));
  for (const relative of [
    ...(yield* fs.readDirectory(path.join(canonicalRoot, "docs"), { recursive: true }))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `docs/${file}`),
    ...(yield* fs.readDirectory(path.join(canonicalRoot, "skills"), { recursive: true }))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `skills/${file}`),
  ]) {
    const canonical = yield* fs.readFileString(path.join(canonicalRoot, relative));
    const packed = yield* fs.readFileString(path.join(workspace, "node_modules/keenko/dist/generators/sync/files", relative));
    const generated = yield* fs.readFileString(path.join(workspace, ".keenko", relative));
    yield* assert(packed === canonical, `Packed ${relative} guidance differs from canonical source`);
    yield* assert(generated === canonical, `Sync did not emit canonical ${relative} guidance`);
  }
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const canonical = yield* fs.readFileString(path.join(canonicalRoot, "../fragments", file));
    const packed = yield* fs.readFileString(path.join(workspace, "node_modules/keenko/dist/generators/sync/fragments", file));
    const generated = yield* fs.readFileString(path.join(workspace, file));
    yield* assert(packed === canonical, `Packed ${file} fragment differs from canonical source`);
    yield* assert(
      generated.includes(`<!-- keenko:start -->\n\n${canonical.trimEnd()}\n\n<!-- keenko:end -->`),
      `Sync did not emit canonical ${file} routing`
    );
  }
  yield* assert(
    (yield* fs.readFileString(path.join(workspace, "node_modules/keenko/README.md"))) ===
      (yield* fs.readFileString(yield* path.fromFileUrl(new URL("../README.md", import.meta.url)))),
    "Packed README differs from repository guidance"
  );
  yield* Console.log("All canonical Markdown guidance matches packed and synchronized content byte-for-byte.");
});

const verifyContext7 = E.fn("product.verifyContext7")(function* (workspace: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const codex = yield* fs.readFileString(path.join(workspace, ".codex/config.toml"));
  yield* S.decodeUnknownEffect(
    S.Struct({ mcp_servers: S.Struct({ context7: S.Struct({ url: S.Literal("https://mcp.context7.com/mcp") }) }) })
  )(parseToml(codex));
  yield* S.decodeEffect(
    S.fromJsonString(
      S.Struct({
        mcpServers: S.Struct({ context7: S.Struct({ type: S.Literal("http"), url: S.Literal("https://mcp.context7.com/mcp") }) }),
      })
    )
  )(yield* fs.readFileString(path.join(workspace, ".mcp.json")));
  for (const file of ["AGENTS.md", "CLAUDE.md", ".keenko/docs/core/agent-behavior.md"]) {
    const guidance = yield* fs.readFileString(path.join(workspace, file));
    yield* assert(guidance.includes("Use Context7 automatically"), `${file} lacks automatic Context7 routing`);
    yield* assert(guidance.includes("If Context7 is unavailable"), `${file} lacks Context7 fallback`);
    const authority = [
      "human/project/repository authority",
      "installed source/types",
      "installed package-owned or current first-party guidance",
      "Context7 retrieval",
      "model memory",
    ];
    // Read the retrieval hierarchy itself, after any earlier TanStack-specific instructions.
    const start = guidance.indexOf("human/project/repository authority");
    let previous = start - 1;
    for (const owner of authority) {
      const position = guidance.indexOf(owner, previous + 1);
      yield* assert(position > previous, `${file} has incorrect retrieval authority order at ${owner}`);
      previous = position;
    }
  }
  yield* Console.log("Context7 project configuration and authority verified for Codex and Claude Code.");
});

const verifyContext7Ownership = E.fn("product.verifyContext7Ownership")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = [".codex/config.toml", ".mcp.json", "AGENTS.md", "CLAUDE.md", ".keenko/docs/core/agent-behavior.md"];
  const original = new Map<string, string>();
  for (const file of files) original.set(file, yield* fs.readFileString(path.join(workspace, file)));
  const codex = "# Project comment\n[mcp_servers.\"context7\"]\nurl = 'https://mcp.context7.com/mcp'\nenabled = true\nrequired = false\n";
  const claude = '{ "mcpServers": { "context7": { "url": "https://mcp.context7.com/mcp", "type": "streamable-http", "headers": {} } } }\n';
  yield* fs.writeFileString(path.join(workspace, ".codex/config.toml"), codex);
  yield* fs.writeFileString(path.join(workspace, ".mcp.json"), claude);
  yield* command(workspace, env, "bun", ["x", "nx", "sync"]);
  yield* assert(
    (yield* fs.readFileString(path.join(workspace, ".codex/config.toml"))) === codex,
    "Equivalent Codex configuration was rewritten"
  );
  yield* assert((yield* fs.readFileString(path.join(workspace, ".mcp.json"))) === claude, "Equivalent Claude configuration was rewritten");

  const customCodex = '# Project comment\nmodel = "custom"\n[mcp_servers.other]\ncommand = "local"\n';
  yield* fs.writeFileString(path.join(workspace, ".codex/config.toml"), customCodex);
  yield* fs.writeFileString(path.join(workspace, ".mcp.json"), '{"metadata":"keep","mcpServers":{"other":{"command":"local"}}}');
  yield* command(workspace, env, "bun", ["x", "nx", "sync"]);
  yield* assert((yield* fs.readFileString(path.join(workspace, ".codex/config.toml"))).startsWith(customCodex), "Codex user text was lost");
  const updatedClaude = yield* S.decodeEffect(
    S.fromJsonString(S.Struct({ mcpServers: S.Struct({ other: S.Struct({ command: S.Literal("local") }) }), metadata: S.Literal("keep") }))
  )(yield* fs.readFileString(path.join(workspace, ".mcp.json")));
  yield* assert(updatedClaude.metadata === "keep", "Claude user configuration was lost");
  yield* verifyContext7(workspace);

  for (const [file, source] of [
    [".codex/config.toml", '[mcp_servers.context7]\nurl = "https://custom.example/mcp"\n'],
    [
      ".codex/config.toml",
      '# Preserve comments and spacing\nmodel  =  "custom" # Project model\nmcp_servers = { other = { command = "local" } } # User MCPs\n',
    ],
    [".mcp.json", '{"mcpServers":{"context7":{"type":"http","url":"https://custom.example/mcp"}}}'],
  ]) {
    const previous = yield* fs.readFileString(path.join(workspace, file));
    yield* fs.writeFileString(path.join(workspace, file), source);
    const before = new Map<string, string>();
    for (const owned of files) before.set(owned, yield* fs.readFileString(path.join(workspace, owned)));
    const output = yield* command(workspace, env, "bun", ["x", "nx", "sync"], "failure");
    yield* assert(output.includes("reconcile it manually"), `Missing actionable ${file} conflict`);
    if (source.includes("mcp_servers ="))
      yield* assert(output.includes("Add the hosted context7 entry manually"), "Missing sealed TOML reconciliation instructions");
    for (const [owned, content] of before)
      yield* assert((yield* fs.readFileString(path.join(workspace, owned))) === content, `Conflicting sync changed ${owned}`);
    yield* fs.writeFileString(path.join(workspace, file), previous);
  }
  for (const [file, content] of original) yield* fs.writeFileString(path.join(workspace, file), content);
  yield* command(workspace, env, "bun", ["x", "nx", "sync:check"]);
  yield* Console.log("Packed Context7 ownership verified: equivalent entries, unrelated configuration and atomic conflicts.");
});

interface ReleasedWorkspace {
  readonly workspace: string;
  readonly version: string;
}

const verifySupportedUpgrade = E.fn("product.verifySupportedUpgrade")(function* (
  released: ReleasedWorkspace,
  env: Record<string, string>,
  packageVersion: string,
  roles: DependencyBaseline
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { workspace, version: sourceVersion } = released;
  const label = `supported ${sourceVersion} forward upgrade in ${path.basename(workspace)}`;
  const upgradeStartedAt = yield* startPhase(label);
  const target = roleBaseline(roles, ["web"]);
  const lockPath = path.join(workspace, "bun.lock");
  const installedPath = path.join(workspace, "node_modules/keenko/package.json");
  yield* assert(
    (yield* S.decodeEffect(sVersionPackage)(yield* fs.readFileString(installedPath))).version === sourceVersion,
    `Upgrade source is not the published ${sourceVersion} package`
  );
  const helperPath = "packages/backend/data/confect.ts";
  const compilerPath = path.join(workspace, "packages/backend/tsconfig.json");
  const sCompiler = S.Struct({ compilerOptions: S.Record(S.String, S.Unknown) });
  const compilerBefore = parseJson<typeof sCompiler.Type>(yield* fs.readFileString(compilerPath));
  const preserved = new Map<string, string>();
  for (const relative of [
    helperPath,
    "oxlint.config.ts",
    "packages/backend/confect/workos.ts",
    "packages/backend/confect/identity.impl.ts",
    "apps/web/src/router.tsx",
    "apps/web/src/routes/mon-espace.tsx",
  ])
    preserved.set(relative, yield* fs.readFileString(path.join(workspace, relative)));
  yield* verifyContext7(workspace);
  const sourceVersions = yield* S.decodeEffect(S.fromJsonString(S.Record(S.String, S.String)))(
    yield* command(workspace, env, "node", [
      "--input-type=module",
      "--eval",
      'import {packageVersions} from "./node_modules/keenko/dist/generators/versions.js"; console.log(JSON.stringify(packageVersions));',
    ])
  );
  const sourceTarget: Record<string, DependencyBaseline[string]> = {};
  for (const file of Object.keys(target)) {
    const manifest = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(path.join(workspace, file)));
    sourceTarget[file] = {
      dependencies: Object.fromEntries(Object.entries(manifest.dependencies ?? {}).filter(([name]) => name in sourceVersions)),
      devDependencies: Object.fromEntries(Object.entries(manifest.devDependencies ?? {}).filter(([name]) => name in sourceVersions)),
    };
  }
  yield* verifyDependencySlots(workspace, sourceTarget);
  yield* verifyInstalledSlots(workspace, sourceTarget, yield* fs.readFileString(lockPath));
  const changed = Object.entries(target).flatMap(([file, sections]) =>
    dependencySections.flatMap((section) =>
      Object.entries(sections[section])
        .filter(([name, version]) => sourceVersions[name] !== version)
        .map(([name, version]) => `${file}#${section}.${name}: ${sourceVersions[name]} -> ${version}`)
    )
  );
  yield* assert(changed.length > 0, "The target tuple did not update consumer dependency versions");
  // Exercise managed version, placement and presence ownership plus foreign preservation.
  const rootManifestPath = path.join(workspace, "package.json");
  const rootManifest = yield* S.decodeEffect(sManifest)(yield* fs.readFileString(rootManifestPath));
  const rootDependencies = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(rootManifestPath));
  yield* fs.writeFileString(
    rootManifestPath,
    serializeJson({
      ...rootManifest,
      dependencies: { ...rootDependencies.dependencies, "is-number": "7.0.0" },
    })
  );
  const sharedPath = path.join(workspace, "packages/shared/package.json");
  const shared = yield* S.decodeEffect(sManifest)(yield* fs.readFileString(sharedPath));
  yield* fs.writeFileString(sharedPath, serializeJson({ ...shared, dependencies: {}, devDependencies: { effect: sourceVersions.effect } }));
  const backendPath = path.join(workspace, "packages/backend/package.json");
  const backend = yield* S.decodeEffect(sManifest)(yield* fs.readFileString(backendPath));
  const backendSlots = yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(backendPath));
  yield* fs.writeFileString(
    backendPath,
    serializeJson({
      ...backend,
      devDependencies: Object.fromEntries(Object.entries(backendSlots.devDependencies ?? {}).filter(([name]) => name !== "@confect/test")),
    })
  );
  yield* command(workspace, env, "bun", ["install"]);
  const before = new Map<string, DependencySections>();
  for (const relative of Object.keys(target))
    before.set(relative, yield* S.decodeEffect(sDependencySections)(yield* fs.readFileString(path.join(workspace, relative))));
  const preparedLock = yield* fs.readFileString(lockPath);
  yield* command(workspace, env, "bun", ["x", "nx", "migrate", `keenko@${packageVersion}`]);
  yield* assert((yield* fs.readFileString(lockPath)) === preparedLock, "Nx preparation changed the Bun-owned lockfile");
  yield* command(workspace, env, "bun", ["install"]);
  yield* assert(
    (yield* S.decodeEffect(sVersionPackage)(yield* fs.readFileString(installedPath))).version === packageVersion,
    "Stable upgrade did not install the packed candidate"
  );
  const planSource = yield* fs.readFileString(path.join(workspace, "migrations.json"));
  const plan = yield* S.decodeEffect(S.fromJsonString(S.Struct({ migrations: S.Array(S.Struct({ name: S.String, package: S.String })) })))(
    planSource
  );
  yield* assert(
    plan.migrations.length === 1 && plan.migrations[0].name === "2.0.0-convex-auth" && plan.migrations[0].package === "keenko",
    "Native Nx did not select exactly the current dependency migration"
  );
  yield* command(workspace, env, "bun", ["x", "nx", "migrate", "--run-migrations"]);
  yield* command(workspace, env, "bun", ["install"]);
  yield* verifyDependencySlots(workspace, target, before);
  yield* assert(
    serializeJson(parseJson(yield* fs.readFileString(compilerPath))) ===
      serializeJson({ ...compilerBefore, compilerOptions: { ...compilerBefore.compilerOptions, allowImportingTsExtensions: true } }),
    "Upgrade changed backend compiler settings beyond official TypeScript test-export support"
  );
  yield* verifyInstalledSlots(workspace, target, yield* fs.readFileString(lockPath));
  for (const [relative, content] of preserved)
    yield* assert((yield* fs.readFileString(path.join(workspace, relative))) === content, `Upgrade changed consumer-owned ${relative}`);
  yield* command(workspace, env, "bun", ["x", "nx", "sync"]);
  yield* verifyCanonicalGuidance(workspace);
  yield* verifyContext7(workspace);
  yield* reconcileConsumerAuth(workspace);
  yield* command(workspace, env, "bun", ["run", "codegen"]);
  yield* command(workspace, env, "bun", ["run", "format"]);
  // The neutral consumer has reviewed its explicit source adaptation and regenerated deployment artifacts.
  yield* command(workspace, env, "git", ["add", "."]);
  yield* command(workspace, env, "git", [
    "-c",
    "user.name=Keenko product fixture",
    "-c",
    "user.email=fixture@keenko.invalid",
    "commit",
    "-m",
    "Adapt consumer auth and regenerate the qualified baseline",
  ]);
  const compatibilityStartedAt = yield* startPhase("supported upgrade compatibility verification");
  const initialResolution = yield* verifyResolution(workspace, env);

  yield* verifyConvexAuthTest(workspace, env);
  yield* verifyBackendTestOwnership(workspace, env);
  yield* verifyTestingTuple(workspace, env, ["web"]);
  yield* completePhase("supported upgrade compatibility verification", compatibilityStartedAt);
  yield* command(workspace, env, "env", ["-u", "CI", ...withoutBackendWorkOSEnv, "bun", "run", "check"]);
  yield* verifyPublicSsr(workspace, env);
  const stabilityStartedAt = yield* startPhase("supported upgrade reinstall and sync idempotence");
  yield* verifyReinstalls(workspace, env, initialResolution);
  yield* verifySyncRerun(workspace, env);
  yield* verifyInstalledSlots(workspace, target, yield* fs.readFileString(lockPath));
  yield* completePhase("supported upgrade reinstall and sync idempotence", stabilityStartedAt);
  const converged = new Map<string, string>();
  for (const file of [...Object.keys(target), "bun.lock", "oxlint.config.ts", "packages/backend/tsconfig.json", helperPath])
    converged.set(file, yield* fs.readFileString(path.join(workspace, file)));
  yield* command(workspace, env, "bun", ["x", "nx", "migrate", "--run-migrations"]);
  for (const [file, contents] of converged)
    yield* assert((yield* fs.readFileString(path.join(workspace, file))) === contents, `Migration rerun changed ${file}`);
  yield* fs.makeDirectory(path.join(workspace, "docs/project/migrations"), { recursive: true });
  yield* fs.rename(path.join(workspace, "migrations.json"), path.join(workspace, "docs/project/migrations/2.0.0-rc.0-applied.json"));
  yield* assert(!(yield* fs.exists(path.join(workspace, "migrations.json"))), "Completed plan remained active");
  yield* Console.log(`Installed dependency changes for ${label}:\n${changed.join("\n")}`);
  yield* completePhase(label, upgradeStartedAt);
});

const verifyTypePolicy = E.fn("product.verifyTypePolicy")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [relative, allowed] of [
    ["packages/backend/features/keenko-type-policy-probe.ts", true],
    ["packages/backend/domain/nested/keenko-type-policy-probe.ts", true],
    ["packages/shared/src/keenko-type-policy-probe.ts", true],
    ["packages/shared/src/nested/keenko-type-policy-probe.ts", true],
    ["packages/ui/src/keenko-type-policy-probe.ts", false],
    ["apps/web/src/keenko-type-policy-probe.ts", false],
  ] as const) {
    const probe = path.join(workspace, relative);
    const folder = path.dirname(probe);
    const existed = yield* fs.exists(folder);
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* fs.writeFileString(probe, "export type PolicyProbe = { readonly value: string };\n");
    const output = yield* command(workspace, env, "bun", ["x", "oxlint", relative], allowed ? "success" : "failure");
    yield* assert(
      allowed || output.includes("consistent-type-definitions"),
      `Other workspace lost its type-definition policy: ${relative}`
    );
    yield* fs.remove(probe);
    if (!existed) yield* fs.remove(folder, { recursive: true });
  }
  yield* Console.log("Effective Oxlint type policy verified: backend/shared allow types; UI/application retain their existing rule.");
});

const verifyBackendConfiguration = E.fn("product.verifyBackendConfiguration")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backend = path.join(workspace, "packages/backend");
  const config = yield* S.decodeEffect(S.fromJsonString(S.Struct({ include: S.Array(S.String) })))(
    yield* fs.readFileString(path.join(backend, "tsconfig.json"))
  );
  for (const pattern of ["data/**/*.ts", "features/**/*.ts", "domain/**/*.ts", "errors/**/*.ts"])
    yield* assert(config.include.includes(pattern), `Backend compiler omits ${pattern}`);
  for (const folder of ["data", "domain", "errors"]) {
    const probe = path.join(backend, folder, "keenko-compiler-probe.ts");
    yield* fs.makeDirectory(path.dirname(probe), { recursive: true });
    yield* fs.writeFileString(probe, 'export const invalid: number = "not a number";\n');
    const output = yield* command(workspace, env, "bun", ["x", "nx", "run", "backend:typecheck", "--outputStyle=static"], "failure");
    yield* assert(output.includes(`${folder}/keenko-compiler-probe.ts`), `Compiler did not check the ${folder} owner`);
    yield* fs.remove(probe);
  }
});

const verifySyncRerun = E.fn("product.verifySyncRerun")(function* (workspace: string, env: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = [
    "AGENTS.md",
    "CLAUDE.md",
    ".codex/config.toml",
    ".mcp.json",
    "CONTEXT.md",
    "nx.json",
    "package.json",
    "bun.lock",
    "bunfig.toml",
  ];
  for (const directory of [".keenko", ".agents", ".claude"])
    for (const relative of yield* fs.readDirectory(path.join(workspace, directory), { recursive: true })) {
      const file = path.join(directory, relative);
      if ((yield* fs.stat(path.join(workspace, file))).type === "File") files.push(file);
    }
  const before = new Map<string, string>();
  for (const file of files) before.set(file, yield* fs.readFileString(path.join(workspace, file)));
  yield* command(workspace, env, "bun", ["x", "nx", "sync"]);
  for (const [file, contents] of before)
    yield* assert((yield* fs.readFileString(path.join(workspace, file))) === contents, `Sync rerun changed ${file}`);
  yield* command(workspace, env, "bun", ["x", "nx", "sync:check"]);
  yield* Console.log(`Sync rerun preserved ${files.length} managed files and the Bun lockfile.`);
});

const startShadcnFixtureRegistry = E.fn("product.startShadcnFixtureRegistry")(function* (repository: string, fixtureVersion: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* spawner.spawn(
    ChildProcess.make("bun", ["run", "tests/shadcn-registry-fixture.ts"], {
      cwd: repository,
      env: { SHADCN_FIXTURE_VERSION: fixtureVersion },
      extendEnv: true,
      forceKillAfter: "5 seconds",
      stderr: "inherit",
      stdout: "inherit",
    })
  );
});

const assertRetiredCompatibilityAbsent = E.fn("product.assertRetiredCompatibilityAbsent")(function* (installedRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const artifact of ["dist/compatibility/authkit-test.js", "dist/compatibility/files/workos-authkit-0.2.10.patch"])
    yield* assert(!(yield* fs.exists(path.join(installedRoot, artifact))), `Obsolete WorkOS compatibility asset shipped: ${artifact}`);
});

const product = E.gen(function* () {
  // oxlint-disable-next-line effect/noGlobals -- process arguments are the published-test command boundary.
  const { guidanceOnly, shadcnCompatibility, source } = yield* parseVerification(process.argv.slice(2));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repository = yield* path.fromFileUrl(new URL("../", import.meta.url));
  const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "keenko-product-" });
  const env = {
    CI: "true",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig-global"),
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_VALUE_0: "true",
    NX_DAEMON: "false",
    NX_INTERACTIVE: "false",
    VITE_CONVEX_URL: "https://keenko-test.convex.cloud",
    WORKOS_COOKIE_PASSWORD: "",
  };
  const preparationStartedAt = yield* startPhase("package preparation and registry setup");
  const { bootstrapEnv, localLicense, packageVersion, releasedWorkspaces } = yield* preparePackageSource(
    source,
    repository,
    temporary,
    env,
    !guidanceOnly && !shadcnCompatibility && source._tag === "local"
  );
  yield* completePhase("package preparation and registry setup", preparationStartedAt);
  if (!shadcnCompatibility && source._tag === "local") yield* startShadcnFixtureRegistry(repository, packageVersion);

  const identity = "product-acceptance";
  const createArguments = [
    "create-nx-workspace@23.3.0",
    identity,
    source._tag === "local" ? "--preset=keenko" : `--preset=${source.preset}`,
    "--packageManager=bun",
    "--nxCloud=skip",
    "--interactive=false",
    "--trustThirdPartyPreset",
  ];
  const freshStartedAt = yield* startPhase("fresh product verification");
  const creationStartedAt = yield* startPhase("fresh workspace creation");
  const createOutput = yield* command(temporary, bootstrapEnv, "env", [...withoutBackendWorkOSEnv, "bunx", ...createArguments]);
  yield* assert(!createOutput.includes("MODULE_TYPELESS_PACKAGE_JSON"), "Creation emitted a module-typeless package warning");
  yield* completePhase("fresh workspace creation", creationStartedAt);

  const workspace = path.join(temporary, identity);
  const freshCompatibilityStartedAt = yield* startPhase("fresh compatibility verification");
  // Fresh owns a coherent bootstrap cohort; upgrades preserve scaffolds outside managed slots.
  yield* verifyFreshNxCohort(workspace);
  yield* verifyTypePolicy(workspace, env);
  yield* verifyBackendConfiguration(workspace, env);
  const initialResolution = yield* verifyResolution(workspace, env);
  yield* verifyConvexAuthTest(workspace, env);
  const roles = yield* S.decodeEffect(sDependencyBaseline)(
    yield* fs.readFileString(yield* path.fromFileUrl(new URL("fixtures/current-dependencies.json", import.meta.url)))
  );
  yield* assert(
    Object.keys(roles).join("|") === "root|application|backend|ui|shared",
    "Current dependency fixture is not the five-role contract"
  );
  yield* assert(
    roles.root.devDependencies["oxlint-plugin-effect"] === packageVersions["oxlint-plugin-effect"],
    "Current managed plugin expectation differs from packageVersions"
  );
  const consumerLint = yield* fs.readFileString(path.join(workspace, "oxlint.config.ts"));
  yield* assert(
    !consumerLint.includes("effect/noEffectRunInTests"),
    "Repository Bun-test exception leaked into the generated consumer config"
  );
  const target = roleBaseline(roles, ["web"]);
  yield* verifySlotCount(target, 1);
  yield* verifyDependencySlots(workspace, target);
  yield* verifyInstalledSlots(workspace, target, yield* fs.readFileString(path.join(workspace, "bun.lock")));
  yield* verifyBackendTestOwnership(workspace, env);
  yield* verifyTestingTuple(workspace, env, ["web"]);
  // Deliberately unordered properties must pass the actual fresh consumer policy.
  const orderProbe = path.join(workspace, "packages/backend/domain/keenko-order-probe.ts");
  yield* fs.makeDirectory(path.dirname(orderProbe), { recursive: true });
  yield* fs.writeFileString(
    orderProbe,
    [
      'import { Schema as S } from "effect";',
      "",
      'export const sIssue = S.Literals(["zeta", "alpha"]);',
      "export type Issue = typeof sIssue.Type;",
      "export const defaults = { zeta: 1, alpha: 2 };",
      "export function patch(resource: Resource, { zeta, alpha }: PatchArgs) { return { ...resource, zeta, alpha }; }",
      "type PatchArgs = { zeta: number; alpha: number };",
      `// TYPES ${"-".repeat(131)}`,
      "type Resource = { zeta: number; alpha: number };",
      "",
    ].join("\n")
  );
  yield* command(workspace, env, "bun", ["x", "oxlint", "packages/backend/domain/keenko-order-probe.ts"]);
  yield* verifyConfectTuple(workspace, env).pipe(E.ensuring(fs.remove(orderProbe, { force: true }).pipe(E.orDie)));
  yield* completePhase("fresh compatibility verification", freshCompatibilityStartedAt);
  const assertionsStartedAt = yield* startPhase("distribution assertions");
  yield* assert(yield* fs.exists(path.join(workspace, "packages/backend/data/confect.ts")), "Fresh backend must use data/confect.ts");
  yield* assert(
    !(yield* fs.exists(path.join(workspace, "packages/backend/features/confect.ts"))),
    "Fresh backend must not put persistence helpers in features"
  );
  yield* verifyContext7(workspace);
  if (source._tag === "local") yield* verifyCanonicalGuidance(workspace);
  if (source._tag === "local" && !shadcnCompatibility) yield* verifyContext7Ownership(workspace, env);
  for (const file of [
    "CONTEXT.md",
    ".keenko/docs/core/tooling.md",
    ".keenko/skills/grilling/SKILL.md",
    ".keenko/skills/grilling/LICENSE",
    ".agents/skills/grilling/SKILL.md",
    ".claude/skills/grilling/SKILL.md",
    "AGENTS.md",
  ])
    yield* assert(yield* fs.exists(path.join(workspace, file)), `Missing representative shipped file: ${file}`);

  const agents = yield* fs.readFileString(path.join(workspace, "AGENTS.md"));
  yield* assert(
    agents.includes("<!-- keenko:start -->") && agents.includes("<!-- keenko:end -->"),
    "AGENTS.md is missing the Keenko managed markers"
  );
  const installedPackagePath = path.join(workspace, "node_modules/keenko/package.json");
  const installedPackageSource = yield* fs.readFileString(installedPackagePath);
  const installedPackage = yield* S.decodeEffect(sVersionPackage)(installedPackageSource);
  yield* assert(installedPackage.version === packageVersion, `The consumer did not install Keenko ${packageVersion}`);
  if (source._tag === "local") {
    const installedRoot = path.join(workspace, "node_modules/keenko");
    const installedPackageManifest = yield* S.decodeEffect(sManifest)(installedPackageSource);
    yield* assert(
      installedPackageManifest["nx-migrations"] === "./migrations.json",
      "Packed package lacks its current migration collection"
    );
    yield* assert(
      (yield* fs.readDirectory(path.join(installedRoot, "dist/migrations"))).toSorted().join(",") ===
        "managed-dependencies.d.ts,managed-dependencies.d.ts.map,managed-dependencies.js",
      "Packed migrations contain unexpected factories or assets"
    );
    yield* assert(
      (yield* fs.readFileString(path.join(installedRoot, "migrations.json"))) ===
        (yield* fs.readFileString(path.join(repository, "migrations.json"))),
      "Packed migration metadata differs from the reviewed collection"
    );
    yield* assertRetiredCompatibilityAbsent(installedRoot);
    for (const artifact of [
      "dist/compatibility/convex-auth.js",
      "dist/generators/preset/files/backend/vitest.config.ts.template",
      "dist/generators/preset/files/backend/data/confect.ts.template",
      "dist/generators/sync/files/docs/core/migrations.md",
    ])
      yield* assert(yield* fs.exists(path.join(installedRoot, artifact)), `Missing current generator/guidance artifact: ${artifact}`);
    yield* assert(
      !(yield* fs.exists(path.join(installedRoot, "dist/generators/preset/files/backend/features/confect.ts.template"))),
      "Packed fresh preset still puts persistence helpers in features"
    );
  }
  const packedLicense = yield* fs.readFileString(
    path.join(workspace, "node_modules/keenko/dist/generators/sync/files/skills/grilling/LICENSE")
  );
  if (O.isSome(localLicense))
    yield* assert(packedLicense === localLicense.value, "The packed Keenko artifact changed the representative skill license");
  yield* completePhase("distribution assertions", assertionsStartedAt);

  if (shadcnCompatibility) {
    const shadcnStartedAt = yield* startPhase("live shadcn compatibility");
    const uiPackage = yield* S.decodeEffect(sDependenciesPackage)(
      yield* fs.readFileString(path.join(workspace, "packages/ui/package.json"))
    );
    const shadcnVersion = uiPackage.dependencies.shadcn;
    yield* assert(exactSemver.test(shadcnVersion), `Generated packages/ui does not pin an exact shadcn version: ${shadcnVersion}`);
    yield* command(path.join(workspace, "apps/web"), env, "node", [
      path.join(workspace, "packages/ui/node_modules/shadcn/dist/index.js"),
      "add",
      "button",
      "input-otp",
      "--yes",
      "--overwrite",
    ]);
    for (const component of ["button.tsx", "input-otp.tsx"]) {
      yield* assert(
        yield* fs.exists(path.join(workspace, "packages/ui/src/components", component)),
        `shadcn did not route ${component} to packages/ui`
      );
      yield* assert(
        !(yield* fs.exists(path.join(workspace, "apps/web/src/components/ui", component))),
        `shadcn created an app-local ${component}`
      );
    }
    const updatedUiPackage = yield* S.decodeEffect(sDependenciesPackage)(
      yield* fs.readFileString(path.join(workspace, "packages/ui/package.json"))
    );
    yield* assert(Object.hasOwn(updatedUiPackage.dependencies, "input-otp"), "packages/ui does not own the input-otp dependency");
    yield* command(path.join(workspace, "packages/ui"), env, "bun", [
      "--eval",
      'import { OTPInput } from "input-otp"; if (!OTPInput) throw new Error("Missing input-otp dependency");',
    ]);
    yield* completePhase("live shadcn compatibility", shadcnStartedAt);
    yield* completePhase("fresh product verification", freshStartedAt);
    return;
  }

  const verificationStartedAt = yield* startPhase("first-install canonical verification");
  const intentOutput = yield* command(workspace, env, "bun", ["node_modules/@tanstack/intent/dist/cli.mjs", "list", "--json"]);
  yield* assert(
    intentOutput.includes("@tanstack/react-table"),
    "TanStack Intent did not discover the skill-bearing installed Table package"
  );
  const checkOutput = yield* command(workspace, env, "env", ["-u", "CI", ...withoutBackendWorkOSEnv, "bun", "run", "check"]);
  yield* verifyPublicSsr(workspace, env);
  yield* assert(!checkOutput.includes("MODULE_TYPELESS_PACKAGE_JSON"), "Fresh check emitted a module-typeless package warning");
  yield* completePhase("first-install canonical verification", verificationStartedAt);

  if (source._tag === "local") {
    const shadcnStartedAt = yield* startPhase("deterministic shadcn compatibility");
    const uiPackagePath = path.join(workspace, "packages/ui/package.json");
    const uiPackage = yield* S.decodeEffect(sDependenciesPackage)(yield* fs.readFileString(uiPackagePath));
    const shadcnVersion = uiPackage.dependencies.shadcn;
    yield* assert(exactSemver.test(shadcnVersion), `Generated packages/ui does not pin an exact shadcn version: ${shadcnVersion}`);
    yield* command(path.join(workspace, "apps/web"), { ...bootstrapEnv, REGISTRY_URL: "http://127.0.0.1:4874/r" }, "node", [
      path.join(workspace, "packages/ui/node_modules/shadcn/dist/index.js"),
      "add",
      "fixture-button",
      "input-otp",
      "--yes",
    ]);
    for (const component of ["fixture-button.tsx", "input-otp.tsx"]) {
      yield* assert(
        yield* fs.exists(path.join(workspace, "packages/ui/src/components", component)),
        `shadcn did not route ${component} to packages/ui`
      );
      yield* assert(
        !(yield* fs.exists(path.join(workspace, "apps/web/src/components/ui", component))),
        `shadcn created an app-local ${component}`
      );
    }
    const updatedUiPackage = yield* S.decodeEffect(sDependenciesPackage)(yield* fs.readFileString(uiPackagePath));
    yield* assert(
      Object.hasOwn(updatedUiPackage.dependencies, "keenko-shadcn-fixture"),
      "packages/ui does not own the shadcn fixture dependency"
    );
    yield* command(path.join(workspace, "packages/ui"), bootstrapEnv, "bun", [
      "--eval",
      'import { marker } from "keenko-shadcn-fixture"; if (marker !== "installed") throw new Error("Missing shadcn fixture dependency");',
    ]);
    yield* completePhase("deterministic shadcn compatibility", shadcnStartedAt);
  }

  const reinstallStartedAt = yield* startPhase("fresh frozen and idempotent reinstall verification");
  yield* verifyReinstalls(workspace, bootstrapEnv, initialResolution);
  yield* verifySyncRerun(workspace, bootstrapEnv);
  const reinstalledPackage = yield* S.decodeEffect(sVersionPackage)(yield* fs.readFileString(installedPackagePath));
  yield* assert(reinstalledPackage.version === packageVersion, `The consumer did not reinstall Keenko ${packageVersion}`);
  yield* completePhase("fresh frozen and idempotent reinstall verification", reinstallStartedAt);
  yield* completePhase("fresh product verification", freshStartedAt);

  if (source._tag === "published") return;

  for (const released of releasedWorkspaces) yield* verifySupportedUpgrade(released, bootstrapEnv, packageVersion, roles);
});

// This is an explicit source adaptation owned by the neutral consumer fixture,
// never a Keenko migration. Real consumers must reconcile their own source/data.
const reconcileConsumerAuth = E.fn("product.reconcileConsumerAuth")(function* (workspace: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backend = yield* S.decodeEffect(S.fromJsonString(S.Struct({ name: S.String })))(
    yield* fs.readFileString(path.join(workspace, "packages/backend/package.json"))
  );
  const identity = backend.name.slice(1, -"/backend".length);
  const templates = path.join(workspace, "node_modules/keenko/dist/generators/preset/files");
  const owned = [
    "backend/confect/auth.ts",
    "backend/confect/http.ts",
    "backend/confect/identity.spec.ts",
    "backend/confect/identity.impl.ts",
    "backend/confect/sessions.ts",
    "backend/confect/sessions.spec.ts",
    "backend/confect/sessions.impl.ts",
    "backend/confect/tables/users.ts",
    "backend/test/identity.test.ts",
    "backend/vitest.config.ts",
    "web/messages/en.json",
    "web/messages/fr.json",
    "backend/convex/convex.config.ts",
    "backend/convex/_generated/api.d.ts",
    "web/src/router.tsx",
    "web/src/start.ts",
    "web/src/routes/__root.tsx",
    "web/src/routes/-site-header.tsx",
    "web/src/routes/-sign-in.tsx",
    "web/src/routes/mon-espace.tsx",
    "web/e2e/auth.e2e.ts",
  ];
  for (const relative of owned) {
    const destination = path.join(workspace, relative.startsWith("backend/") ? "packages" : "apps", relative);
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    yield* fs.writeFileString(
      destination,
      (yield* fs.readFileString(path.join(templates, `${relative}.template`))).replaceAll("<%= workspace %>", identity)
    );
  }
  for (const relative of [
    "packages/backend/confect/workos.ts",
    "packages/backend/confect/workos.spec.ts",
    "packages/backend/confect/workos.impl.ts",
    "apps/web/src/server/auth.ts",
    "apps/web/src/routes/api/auth/sign-in.tsx",
    "apps/web/src/routes/api/auth/callback.tsx",
  ])
    yield* fs.remove(path.join(workspace, relative), { force: true });
  yield* Console.log(
    "Neutral consumer explicitly adapted its owned auth source; the Nx migration did not rewrite application source or identity data."
  );
});

const timedProduct = E.gen(function* () {
  const startedAt = yield* startPhase("total product verification");
  yield* product;
  yield* completePhase("total product verification", startedAt);
});

NodeRuntime.runMain(timedProduct.pipe(E.scoped, E.provide(NodeServices.layer)));
