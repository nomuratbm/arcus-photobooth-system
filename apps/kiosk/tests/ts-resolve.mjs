// Test-only ESM resolver (NOT matched by the `tests/**/*.test.mjs` glob).
//
// apps/kiosk has no bundler-aware test runner installed, but its browser code uses
// bundler-style extensionless / directory imports (detect-faces.ts -> ../overlay/hat-math).
// Node 24's native type-stripping already loads the .ts files; this hook only supplies the
// extension resolution a bundler would do, so the *real* modules import under `node --test`
// without adding a dependency or editing production code / package.json.
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as joinPath } from 'node:path';

const HAS_EXT = /\.[cm]?[jt]sx?$/;

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !HAS_EXT.test(specifier)) {
    const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();
    const abs = joinPath(dirname(parentPath), specifier);
    for (const candidate of [`${abs}.ts`, `${abs}/index.ts`]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return next(pathToFileURL(candidate).href, context);
      }
    }
  }
  return next(specifier, context);
}
