/* oxlint-disable effect/noAsyncFunction, effect/noGlobals, effect/noNewPromise, effect/noNodeBuiltinImport, effect/noModulePathFacts, effect/noTestLifecycleHooks -- This native Bun host adapter resolves repository templates from its module location and orchestrates a disposable generated rendering fixture and child Vitest process. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const repository = path.resolve(import.meta.dir, "..");
const vitest = path.join(repository, "node_modules/vitest/vitest.mjs");
let fixtureRoot = "";

const materializeRoute = async (name: string) => {
  const source = path.join(repository, "src/generators/preset/files/web/src/routes", `${name}.template`);
  const target = path.join(fixtureRoot, "routes", name);
  const template = await readFile(source, "utf-8");
  await writeFile(target, template.replaceAll("<%= workspace %>", "test"));
};

const materialize = async () => {
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "generated-web-rendering-"));
  await symlink(path.join(repository, "node_modules"), path.join(fixtureRoot, "node_modules"), "dir");
  await mkdir(path.join(fixtureRoot, "routes"), { recursive: true });

  await Promise.all([
    materializeRoute("-site-header.tsx"),
    materializeRoute("mon-espace.tsx"),
    materializeRoute("-sign-in.tsx"),
    ...["generated-web-rendering.test.tsx", "mocks.tsx", "vitest.config.ts"].map(async (name) =>
      writeFile(
        path.join(fixtureRoot, name),
        await readFile(path.join(repository, "tests/fixtures/generated-web-rendering", `${name}.template`))
      )
    ),
  ]);
};

beforeAll(materialize, 30_000);
afterAll(() => rm(fixtureRoot, { force: true, recursive: true }));

describe("generated web rendering", () => {
  test("renders locale-sensitive navigation and explicit identity states", async () => {
    // Resolve the repository's Node before entering a fixture with no runtime configuration.
    const node = Bun.spawnSync(["node", "--print", "process.execPath"], { cwd: repository });
    expect(node.exitCode, node.stderr.toString()).toBe(0);
    const process = Bun.spawn([node.stdout.toString().trim(), vitest, "run"], {
      cwd: fixtureRoot,
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);

    expect(`${stdout}\n${stderr}`).toContain("4 passed");
    expect(exitCode).toBe(0);
  }, 30_000);
});
