// Build the artifact that actually gets published: one ESM file, every dependency inside it.
//
// Three reasons the published CLI is a bundle rather than `tsc`'s module tree:
//
//   1. `@mkdwn/core` is proprietary and unpublished. A plain dependency would make
//      `npm install @mkdwn/cli` resolve a package that does not exist on the registry. Bundling
//      is what lets the client be open while the pipeline stays closed.
//   2. The dependency closure is 17 packages and about 17 MB unpacked, most of it KaTeX fonts and
//      the highlight.js grammar set — neither of which the CLI needs as separate files. One
//      bundled file is a fraction of that and pulls nothing at install time, so it also works
//      where lifecycle scripts are disabled (npm 12's default) and in an offline CI.
//   3. `mkdwn check` must not be able to resolve a *different* core than the one it was built
//      with. An installed dependency can be deduped, overridden, or hoisted by the consumer's own
//      tree; a bundle cannot. This is the same "one file, never disagree" property the monorepo had
//      by construction, kept after the split.
//
// What this file also does, because nobody should hand-assemble it: it collects the licence text of
// every package whose code ends up in the bundle, from the bundle's own metafile rather than from a
// manifest. Declared dependencies and actually-bundled code diverge (tree shaking, transitive
// imports), and MIT/BSD attribution has to follow the code that shipped.
//
// No source map is emitted, deliberately. A `.map` next to the bundle would reconstitute the
// proprietary core's TypeScript for anyone who opens devtools, which is the opposite of what
// keeping it private means.
//
// Usage: node scripts/bundle.mjs [--licenses-only]

import { chmodSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'dist')
const bundle = join(out, 'mkdwn.js')
const licenseRoll = join(out, 'THIRD_PARTY_LICENSES.txt')
const licensesOnly = process.argv.includes('--licenses-only')

// --------------------------------------------------------------------------- find the core

function findCore() {
  for (const candidate of [process.argv.find((a) => a.startsWith('--core='))?.slice(7), process.env.MKDWN_CORE, join(root, '..', 'mkdwn-core'), join(root, 'node_modules', '@mkdwn', 'core')]) {
    if (!candidate) continue
    const dir = resolve(candidate)
    if (existsSync(join(dir, 'dist', 'index.js')) && existsSync(join(dir, 'package.json'))) return dir
  }
  return null
}

const core = findCore()
if (core === null) {
  process.stderr.write(
    `cannot find a built @mkdwn/core to bundle.\n\n` +
      `  The published CLI embeds mkdwn-core, and core is not on the public registry. Give this\n` +
      `  script a path to it, in any of these forms:\n\n` +
      `    node scripts/bundle.mjs --core=/path/to/mkdwn-core\n` +
      `    MKDWN_CORE=/path/to/mkdwn-core npm run build\n` +
      `    # a sibling checkout at ../mkdwn-core, built (\`npm install && npm run build\`)\n` +
      `    # or an unpacked release tarball: npm i --no-save ./mkdwn-core-0.1.0.tgz\n\n` +
      `  The dist/index.js of the checkout you point at is what gets inlined, so build core first.\n`,
  )
  process.exit(2)
}

const corePkg = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8'))
const cliPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// ------------------------------------------------------------------------- the bundle itself

const { default: esbuild } = await import('esbuild')

const result = await esbuild.build({
  entryPoints: [join(out, 'main.js')],
  outfile: licensesOnly ? join(out, '.bundle-probe.js') : bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // The type-only vendored package has no runtime; point the import at the real one.
  alias: { '@mkdwn/core': join(core, 'dist', 'index.js') },
  define: { __MKDWN_CORE_VERSION__: JSON.stringify(corePkg.version) },
  metafile: true,
  // Readable on purpose. Minification stops nobody with devtools open, and it destroys the stack
  // traces people paste into a bug report.
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning',
})

if (licensesOnly) rmSync(join(out, '.bundle-probe.js'), { force: true })

// --------------------------------------------------------------- third-party licence rollup

/**
 * The package boundaries inside one metafile input path, outermost first.
 *
 * Paths arrive relative to this repo (`node_modules/…`, `../../mkdwn-core/node_modules/katex/…`),
 * so a single `require.resolve` would find *this* repo's copy of a package that the bundle actually
 * took from core's own `node_modules` — and then attribute the wrong version and the wrong licence
 * text to the shipped bytes. Resolving each boundary against the path it occurred in is the whole
 * point; a nested copy stays attributed to the tree it came from.
 */
function packageBoundaries(input) {
  const parts = resolve(root, input).split(sep)
  const hits = []
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== 'node_modules') continue
    const owner = parts[i + 1]?.startsWith('@') ? `${parts[i + 1]}/${parts[i + 2]}` : parts[i + 1]
    if (!owner) continue
    hits.push({ name: owner, dir: parts.slice(0, i + (owner.includes('/') ? 3 : 2)).join(sep) })
  }
  return hits
}

/** Every third-party package with a file in the bundle, deduped by name, first occurrence wins. */
function bundledPackages() {
  const found = new Map()
  for (const input of Object.keys(result.metafile.inputs)) {
    for (const { name, dir } of packageBoundaries(input)) {
      if (name.startsWith('@mkdwn/')) continue
      if (found.has(name)) continue
      let version = 'unknown'
      try {
        version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? 'unknown'
      } catch {
        /* the file was bundled; the manifest beside it is only needed for the version line */
      }
      found.set(name, { dir, version })
    }
  }
  return [...found.entries()].sort(([a], [b]) => a.localeCompare(b))
}

function licenseText(name, { dir, version }) {
  const manifestFile = join(dir, 'package.json')
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : {}
  const file = ['LICENSE', 'LICENSE.md', 'license', 'LICENCE'].find((candidate) => existsSync(join(dir, candidate)))
  // A package that ships no licence text is a real finding, not something to print quietly: the
  // manifest's SPDX field is then the only claim there is, and it is not the text that must travel.
  const body = file
    ? readFileSync(join(dir, file), 'utf8').trim()
    : `*** No licence file was shipped in ${name}@${manifest.version ?? version}.\n*** The manifest declares licence: ${manifest.license ?? '(none stated)'}.\n*** Obtain the text from https://www.npmjs.com/package/${name} before redistributing this bundle.`
  return `\n${'='.repeat(78)}\n${name}@${manifest.version ?? version} — licence: ${manifest.license ?? 'see the text below'}\n${'='.repeat(78)}\n\n${body}\n`
}

const packages = bundledPackages()
const roll = [
  `@mkdwn/cli ${cliPkg.version} — third-party licences`,
  ``,
  `This file lists every third-party package whose code is compiled into \`dist/mkdwn.js\`,`,
  `collected from the bundle's own module graph (esbuild metafile) rather than from a manifest.`,
  `Each project's own licence governs its use; the notices are reproduced verbatim below.`,
  ``,
  `Bundled core build: mkdwn-core@${corePkg.version} — proprietary; see LICENSE.core in this package.`,
  ``,
  `Generated by scripts/bundle.mjs. Do not edit.`,
  ``,
  ...packages.map(([name, { version }]) => `  ${name}@${version}`),
  ``,
  ...packages.map(([name, info]) => licenseText(name, info)),
].join('\n')

writeFileSync(licenseRoll, roll)

if (licensesOnly) {
  process.stdout.write(`wrote dist/THIRD_PARTY_LICENSES.txt (${packages.length} packages)\n`)
  process.exit(0)
}

// The shebang has to be the first two bytes of the file. esbuild keeps the entry's when it has one,
// but this is a `bin` target and the cost of assuming is an installed command that exits 126.
let emitted = readFileSync(bundle, 'utf8')
if (!emitted.startsWith('#!')) {
  emitted = `#!/usr/bin/env node\n${emitted}`
  writeFileSync(bundle, emitted)
}
// 0755 in the tarball, so unpacking a `npm pack` output on another machine gets a runnable file
// even before the installer's own bin chmod applies.
chmodSync(bundle, 0o755)

const size = Buffer.byteLength(emitted)
process.stdout.write(
  `bundled dist/mkdwn.js — ${(size / 1024 / 1024).toFixed(2)} MiB, ${packages.length} third-party packages, core ${corePkg.version}\n`,
)
