<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Imports

Relative specifiers in this app never carry a `.js` extension (`import { x } from "./display-transform"`, not `"./display-transform.js"`). The files are `.ts`/`.tsx` and Turbopack resolves specifiers literally, so a NodeNext-style `.js` extension fails the build with `Module not found: Can't resolve './x.js'`. This applies to the `lib/overlay/` copies of `shared/hat-math`, which is written the other way on purpose (NodeNext); `npm run sync:kiosk` strips the extensions for you, and the `shared/hat-math` tests guard it.
