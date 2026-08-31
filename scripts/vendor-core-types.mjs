// Regenerate `vendor/mkdwn-core/` — the *types* of the proprietary core, vendored so this
// repository can typecheck without the implementation.
//
// Why vendor at all: the published CLI bundles `@mkdwn/core` into a single file at release, so
// the npm artifact needs no private registry. But a public clone still has to `npm ci` and
// `npm run typecheck`, and `tsc` wants declarations for `import { prepareDocument } from '@mkdwn/core'`.
// Vendoring the emitted `.d.ts` files answers that with the real signatures rather than a
// hand-written stand-in that drifts the first time a rule is added.
//
// What this deliberately does NOT do: provide a runtime. `vendor/mkdwn-core/package.json` has
// `types` and no `main`, so `import '@mkdwn/core'` in a test executed against the vendored copy
// fails with ERR_MODULE_NOT_FOUND. That is the correct outcome. A fake implementation would make
// the core-dependent tests *pass* on substituted numbers, and a CLI whose `check` command passed
// on a stub is the exact bug class this repository exists to avoid. Tests that need real core live
// in `test-with-core/` and run in the release build, where the real package is on disk.
//
// Usage:  node scripts/vendor-core-types.mjs [path-to-mkdwn-core]
// Default path: $MKDWN_CORE, then ../mkdwn-core.
//
// Run it after bumping core, in the same commit that bumps anything the CLI reads, and the
// signature changes show up in `git diff vendor/` — which is the review signal.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'vendor', 'mkdwn-core')

const candidate = process.argv[2] ?? process.env.MKDWN_CORE ?? resolve(root, '..', 'mkdwn-core')

if (!existsSync(join(candidate, 'dist', 'index.d.ts'))) {
  process.stderr.write(
    `no built core at ${candidate}\n` +
      `  vendor/ holds a committed copy, so a public clone does not need this script.\n` +
      `  To regenerate it: build core first (\`cd ${candidate} && npm install && npm run build\`),\n` +
      `  then re-run: node scripts/vendor-core-types.mjs ${candidate}\n`,
  )
  process.exit(2)
}

const corePkg = JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8'))
const declarations = readdirSync(join(candidate, 'dist')).filter((name) => name.endsWith('.d.ts'))

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

/*
 * Comments are stripped with the TypeScript printer, not with a regex.
 *
 * Core's declarations carry its reasoning, and that reasoning is written for the repository it
 * lives in: which header the Transform Rule sets, why `deploy.mjs` and the publish path must agree
 * on a byte, what a staging deployment does to a security contact. It is documentation there and a
 * disclosure here — this repository is public, and a doc comment describing an internal control is
 * the kind of text that should leave with the code it describes, not ahead of it.
 *
 * `removeComments` through the parser is the safe way to do it: nothing about a type signature can
 * be reconstructed from prose, and the printer will not touch a `//` inside a string literal the way
 * a text filter would.
 */
const ts = createRequire(import.meta.url)('typescript')
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true })

let stripped = 0
for (const name of declarations) {
  const source = ts.createSourceFile(name, readFileSync(join(candidate, 'dist', name), 'utf8'), ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
  const before = source.text
  const emitted = printer.printFile(source)
  stripped += (before.match(/^\s*(\/\/|\/?\*)/gm) ?? []).length
  writeFileSync(join(out, name), emitted.endsWith('\n') ? emitted : `${emitted}\n`)
}

writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: '@mkdwn/core',
      version: corePkg.version,
      type: 'module',
      // Types only, on purpose. See the header of scripts/vendor-core-types.mjs.
      types: './index.d.ts',
      description: `Vendored type declarations for mkdwn-core ${corePkg.version}. Not an implementation, not a stub: importing this at runtime fails by design.`,
      private: true,
    },
    null,
    2,
  )}\n`,
)

writeFileSync(
  join(out, 'README.md'),
  `# vendored \`@mkdwn/core\` types — version ${corePkg.version}

Declarations printed from \`mkdwn-core/dist/*.d.ts\` with comments removed — the signatures the CLI
compiles against, and nothing else. No JavaScript here, and none added: the published CLI gets the
implementation by bundling the real package at release time (\`scripts/bundle.mjs\`), never from this
directory. Import it at runtime and you get ERR_MODULE_NOT_FOUND, which is the honest outcome.

The prose was removed on purpose. Core's doc comments describe controls that live in its own
repository — response headers, the object store, the deploy-time checks — and this repository is
public. Reasoning travels with the code it describes.

Regenerate with \`node scripts/vendor-core-types.mjs [path-to-mkdwn-core]\`. Do not edit by hand.
`,
)

process.stdout.write(`vendored ${declarations.length} declaration files from mkdwn-core@${corePkg.version}, ${stripped} comment lines dropped → vendor/mkdwn-core/\n`)
