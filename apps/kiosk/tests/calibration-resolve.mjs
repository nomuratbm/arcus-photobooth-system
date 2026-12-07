// Test-only ESM resolver companion for calibration-smile.mjs (NOT matched by
// the `tests/**/*.test.mjs` glob). Extends ts-resolve.mjs: besides extensionless
// imports, it maps `./foo.js` specifiers onto sibling `foo.ts` sources so the
// shared/scoring modules load from TypeScript source rather than a stale dist.
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as joinPath } from 'node:path';

const HAS_OTHER_EXT = /\.[cm]?[jt]sx?$/;
const JS_EXT = /\.js$/;

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();
    const abs = joinPath(dirname(parentPath), specifier);
    const candidates = [];
    if (JS_EXT.test(specifier) && existsSync(abs.replace(JS_EXT, '.ts'))) {
      candidates.push(abs.replace(JS_EXT, '.ts'));
    } else if (!HAS_OTHER_EXT.test(specifier)) {
      candidates.push(`${abs}.ts`, `${abs}/index.ts`);
    }
    for (const candidate of candidates) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return next(pathToFileURL(candidate).href, context);
      }
    }
  }
  return next(specifier, context);
}
