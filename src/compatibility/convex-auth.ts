/* oxlint-disable effect/noNewError, effect/noThrowStatement, effect/noNullish -- Native package metadata validation rejects consumer conflicts before mutation. */
import { isDeepStrictEqual } from "node:util";

import { Result as R, Schema as S, SemVerRange } from "effect";

// KEE-67: remove after a qualified upstream release declares the test helpers' peers.
export const convexAuthExtensionKey = "@convex-dev/auth@2.1.0";
export const convexAuthTestExtension = {
  peerDependencies: { "convex-test": "^0.0.65", vite: "^8.0.16" },
  peerDependenciesMeta: { "convex-test": { optional: true }, vite: { optional: true } },
};

const sExtensions = S.Record(S.String, S.Unknown);

export function convexAuthExtensions(input: typeof sExtensions.Type = {}) {
  const extensions = S.decodeSync(sExtensions)(input);
  for (const [selector, metadata] of Object.entries(extensions)) {
    if (selector !== "@convex-dev/auth" && !selector.startsWith("@convex-dev/auth@")) continue;
    const range = SemVerRange.parse(selector === "@convex-dev/auth" ? "*" : selector.slice("@convex-dev/auth@".length));
    if (R.isFailure(range) || (SemVerRange.matches(range.success, "2.1.0") && !isDeepStrictEqual(metadata, convexAuthTestExtension)))
      throw new Error(
        `KEE-67 packageExtensions selector ${selector} conflicts with the qualified @convex-dev/auth@2.1.0 metadata. Reconcile it before generation or migration.`
      );
  }
  return { ...extensions, [convexAuthExtensionKey]: convexAuthTestExtension };
}
