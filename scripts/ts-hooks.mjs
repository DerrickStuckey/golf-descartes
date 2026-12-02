// Run the app's TypeScript directly under Node, with no dependencies:
//
//   node --experimental-strip-types --import ./scripts/ts-hooks.mjs some-script.ts
//
// Node's type stripping runs .ts files but resolves specifiers strictly, while the app
// (bundler resolution) imports "./expr" with no extension. This registers a resolve hook
// that, for a relative or absolute-path specifier with no extension imported from a
// .ts/.tsx file, retries it as "<spec>.ts", then "<spec>.tsx", then "<spec>/index.ts".
//
// RULE for any file reached this way (app/engine/*, app/levels.ts, app/expr.ts, scripts/*):
// strip-types only erases annotations, so TS-only syntax that emits code is rejected:
// no enums, no namespaces, no constructor parameter properties, no `import x = require()`.
// Use union types, plain objects and explicit field assignments instead. Type-only
// imports must be marked (`import type` / `{ type X }`) so they are erased. JSX cannot be
// stripped, so .tsx files resolve but cannot be executed.

import { register } from "node:module";

const hooks = `
const EXT = /\\.[cm]?[jt]sx?$|\\.json$/;
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? "";
  const pathLike = ["./", "../", "/", "file:"].some((p) => specifier.startsWith(p));
  if (!pathLike || EXT.test(specifier) || !/\\.tsx?$/.test(parent)) return next(specifier, context);
  for (const suffix of [".ts", ".tsx", "/index.ts"]) {
    try {
      return await next(specifier + suffix, context);
    } catch (e) {
      if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
    }
  }
  return next(specifier, context);
}
`;

register("data:text/javascript," + encodeURIComponent(hooks));
