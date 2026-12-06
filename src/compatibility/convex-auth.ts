/* oxlint-disable effect/noNewError, effect/noThrowStatement, effect/noNullish -- Native package metadata validation rejects consumer conflicts before mutation. */
import { isDeepStrictEqual } from "node:util";

import { Schema as S } from "effect";

// KEE-67: remove after a qualified upstream release declares the test helpers' peers.
export const convexAuthExtensionKey = "@convex-dev/auth@2.1.0";
export const convexAuthTestExtension = {
  peerDependencies: { "convex-test": "^0.0.65", vite: "^8.0.16" },
  peerDependenciesMeta: { "convex-test": { optional: true }, vite: { optional: true } },
};

const sExtensions = S.Record(S.String, S.Unknown);

export function convexAuthExtensions(input: typeof sExtensions.Type = {}) {
  const extensions = S.decodeUnknownSync(sExtensions)(input);
  const existing = extensions[convexAuthExtensionKey];
  if (existing !== undefined && !isDeepStrictEqual(existing, convexAuthTestExtension))
    throw new Error("KEE-67 conflicts with customized @convex-dev/auth@2.1.0 packageExtensions. Reconcile it before migrating.");
  return { ...extensions, [convexAuthExtensionKey]: convexAuthTestExtension };
}
