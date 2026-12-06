/* oxlint-disable effect/noAsyncFunction, effect/noNodeBuiltinImport -- This native Bun fixture invokes Nx's planner and reads published upgrade guidance. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { readJsonFile } from "@nx/devkit";
import { Migrator, type ResolvedMigrationConfiguration } from "nx/src/command-line/migrate/migrate";

const target = "1.0.8-rc.0";
const config = readJsonFile<ResolvedMigrationConfiguration>("migrations.json");

describe("current supported native migration selection", () => {
  test("current upgrade documentation agrees with the supported source and native plan", () => {
    const { version } = readJsonFile<{ version: string }>("tests/fixtures/upgrade-source.json");
    const files = ["README.md", "src/generators/sync/files/docs/core/migrations.md"];
    const contents = files.map((file) => readFileSync(file, "utf-8"));
    for (const [index, content] of contents.entries()) {
      const file = files[index];
      const sourceLabel = file === "README.md" ? "published stable" : "published";
      expect(content).toContain(`${sourceLabel} \`${version}\``);
      expect(content).toContain("`1.0.8-convex-auth`");
      expect(content).not.toContain("1.0.7-managed-dependencies");
      expect(content).not.toContain("1.0.7-rc.0");
      expect(content).toContain("consumer-owned");
    }
    const [readme] = contents;
    expect(readme).toContain("docs/reports/kee-67.md");
    expect(readme).not.toContain("2026-10-19T08:11:01Z");
  });

  for (const source of ["1.0.7"])
    for (const version of [target, "1.0.8"])
      test(`${source} selects the dependency migration for ${version}`, async () => {
        const migrator = new Migrator({
          fetch: async () => ({ ...config, version }),
          from: {},
          getInstalledPackageVersion: () => source,
          interactive: false,
          packageJson: {
            version: "0.0.0",
            name: "consumer",
            devDependencies: { keenko: source },
            dependencies: { "consumer-owned": "^7.0.0" },
          },
          to: {},
        });
        const plan = await migrator.migrate("keenko", version);
        expect(
          plan.migrations.map(({ name, package: owner, version: migrationVersion }) => ({ name, owner, version: migrationVersion }))
        ).toEqual([{ name: "1.0.8-convex-auth", owner: "keenko", version: target }]);
        expect(plan.packageUpdates).toEqual({ keenko: { addToPackageJson: false, version } });
      });
});
