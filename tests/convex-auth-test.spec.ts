/* oxlint-disable effect/noAsyncFunction, effect/noGlobals, effect/noNodeBuiltinImport, effect/noModulePathFacts, effect/noNewPromise, effect/noTryCatch, eslint/no-await-in-loop -- This native Bun host installs a disposable isolated consumer and runs the real compiler and Vitest. */
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseJson } from "@nx/devkit";

import { convexAuthExtensionKey, convexAuthTestExtension } from "../src/compatibility/convex-auth.js";

const repository = path.resolve(import.meta.dir, "..");
const run = async (cwd: string, args: string[]) => {
  const child = Bun.spawn(args, { cwd, stderr: "pipe", stdout: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, output: `${stdout}\n${stderr}` };
};

test("Convex Auth v2 public test helpers compile and execute under isolated installation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keenko-convex-auth-test-"));
  try {
    const roles = parseJson<Record<string, Record<string, Record<string, string>>>>(
      await readFile(path.join(repository, "tests/fixtures/current-dependencies.json"), "utf-8")
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        workspaces: ["apps/*", "packages/*"],
        ...roles.root,
        packageExtensions: { [convexAuthExtensionKey]: convexAuthTestExtension },
      })
    );
    await writeFile(path.join(root, "bunfig.toml"), '[install]\nlinker = "isolated"\nhoist = false\n');
    for (const [role, location] of [
      ["application", "apps/web"],
      ["backend", "packages/backend"],
      ["ui", "packages/ui"],
      ["shared", "packages/shared"],
    ]) {
      await mkdir(path.join(root, location), { recursive: true });
      await writeFile(
        path.join(root, location, "package.json"),
        JSON.stringify({ name: `@convex-auth-proof/${role}`, private: true, type: "module", ...roles[role] })
      );
    }
    const backend = path.join(root, "packages/backend");
    for (const [source, target] of [
      ["convex-auth-test.vitest.ts.template", "convex-auth.test.ts"],
      ["convex-auth-test.types.ts.template", "convex-auth.types.ts"],
    ])
      await writeFile(path.join(backend, target), await readFile(path.join(repository, "tests/fixtures", source)));
    await writeFile(
      path.join(backend, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config"; export default defineConfig({ test: { environment: "node", include: ["convex-auth.test.ts"] } });\n'
    );
    await writeFile(
      path.join(backend, "tsconfig.json"),
      JSON.stringify({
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
    await writeFile(
      path.join(backend, "tsconfig.runtime.json"),
      JSON.stringify({ compilerOptions: { skipLibCheck: false }, extends: "./tsconfig.json", include: ["convex-auth.test.ts"] })
    );
    const compiler = ["node", "../../node_modules/@typescript/native/bin/tsc", "--noEmit", "-p", "tsconfig.json"];
    const install = await run(root, ["bun", "install", "--ignore-scripts"]);
    expect(install.code).toBe(0);
    const lock = await readFile(path.join(root, "bun.lock"), "utf-8");
    for (const args of [["--frozen-lockfile"], []]) {
      const reinstall = await run(root, ["bun", "install", "--ignore-scripts", ...args]);
      expect(reinstall.code).toBe(0);
      expect(await readFile(path.join(root, "bun.lock"), "utf-8")).toBe(lock);
      const probe = await run(root, [
        "node",
        "--input-type=module",
        "--eval",
        await readFile(path.join(repository, "tests/fixtures/product-resolution.mjs.template"), "utf-8"),
        root,
        path.join(root, "resolution.json"),
      ]);
      expect(probe.code, probe.output).toBe(0);
      const types = await run(backend, compiler);
      expect(types.output).not.toContain("error TS");
      expect(types.code).toBe(0);
      const runtimeTypes = await run(backend, [
        "node",
        "../../node_modules/@typescript/native/bin/tsc",
        "--noEmit",
        "-p",
        "tsconfig.runtime.json",
      ]);
      expect(runtimeTypes.output).not.toContain("error TS");
      expect(runtimeTypes.code).toBe(0);
      const runtime = await run(backend, ["bun", "x", "vitest", "run"]);
      expect(runtime.output).toContain("2 passed");
      expect(runtime.code).toBe(0);
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 60_000);
