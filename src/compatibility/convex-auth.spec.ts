import { describe, expect, test } from "vitest";

import { convexAuthExtensionKey, convexAuthExtensions, convexAuthTestExtension } from "./convex-auth.js";

describe("qualified Convex Auth extension selectors", () => {
  for (const selector of [
    "@convex-dev/auth",
    "@convex-dev/auth@*",
    "@convex-dev/auth@^2",
    "@convex-dev/auth@~2.1.0",
    "@convex-dev/auth@2.x",
    "@convex-dev/auth@>=2.0.0 <3",
    "@convex-dev/auth@2.0.0 - 2.2.0",
    "@convex-dev/auth@^1 || ^2",
    "@convex-dev/auth@2.1.0",
    "@convex-dev/auth@latest",
  ])
    test(`rejects conflicting or indeterminate metadata for ${selector}`, () => {
      expect(() => convexAuthExtensions({ [selector]: { dependencies: { vite: "1.0.0" } } })).toThrow(/KEE-67.*selector/u);
    });

  test("preserves unrelated and disjoint selectors and accepts the unchanged qualified entry", () => {
    const existing = {
      "consumer@*": { dependencies: { other: "1.0.0" } },
      "@convex-dev/auth@^1": { peerDependencies: { vite: "^7" } },
      "@convex-dev/auth@>=2.1.1": { peerDependencies: { vite: "^9" } },
      [convexAuthExtensionKey]: convexAuthTestExtension,
    };
    expect(convexAuthExtensions(existing)).toEqual(existing);
    expect(convexAuthExtensions(convexAuthExtensions(existing))).toEqual(existing);
  });

  test("preserves a matching consumer selector only when its metadata is identical", () => {
    expect(convexAuthExtensions({ "@convex-dev/auth@^2": convexAuthTestExtension })).toEqual({
      "@convex-dev/auth@^2": convexAuthTestExtension,
      [convexAuthExtensionKey]: convexAuthTestExtension,
    });
  });
});
