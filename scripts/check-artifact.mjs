// The last gate before `npm publish`. Everything here is a fact about the artifact that is hard to
// check by reading a diff and easy to get wrong: a published npm package is permanent, and a broken
// one gets quoted back at you forever.
//
// `prepublishOnly` runs this, so `npm publish` cannot succeed unless every check below holds.
// Nothing here is advisory: each failure names the file and the repair.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const check = (ok, failure) => {
  if (!ok) problems.push(failure)
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const files = Array.isArray(pkg.files) ? pkg.files : []

// The public repository can prove its packaging is right without ever being able to build the
// artifact, because `mkdwn-core` is not in it. `--manifest-only` is that half: the invariants in
// package.json that decide whether a tarball is installable. CI runs it; `prepublishOnly` runs the
// whole file.
const manifestOnly = process.argv.includes('--manifest-only')

// ---------------------------------------------------------------- it must install and run

check(pkg.private !== true, 'package.json still says "private": true — npm will refuse to publish. Remove it to release.')
check(pkg.publishConfig?.access === 'public', 'package.json publishConfig.access must be "public"; a scoped package defaults to restricted and would publish as invisible.')
check(pkg.publishConfig?.provenance === true, 'package.json publishConfig.provenance must be true, so the registry records which repository and commit produced the artifact.')
check(pkg.license === 'Apache-2.0', `package.json license must be "Apache-2.0" to match LICENSE, got ${JSON.stringify(pkg.license)}.`)
check(pkg.engines?.node === '>=22.11.0', 'package.json engines.node must be ">=22.11.0" — the CLI needs require(esm) interop and the Web Crypto globals. Without it npm installs onto Node 18 and the first run is a stack trace.')

// `files` is what decides whether the tarball contains the runnable entry at all. `.gitignore`
// ignores dist/, and with no `files` field npm honours .gitignore and publishes a package whose bin
// points at a file that is not in it.
check(files.includes('dist/mkdwn.js'), 'package.json files must list "dist/mkdwn.js" explicitly: .gitignore hides dist/, and npm would otherwise publish a package with no runnable entry.')
// `bin` values carry a leading `./` and `files` entries conventionally do not, so both sides are
// normalised before they are compared — a check that reports "your bin is not in your files" when
// the only difference is a dot and a slash teaches people to delete the check.
const clean = (path) => String(path).replace(/^\.\//, '')
const binTargets = Object.values(pkg.bin ?? {}).map(clean)
const covered = (target) => files.map(clean).some((entry) => target === entry || target.startsWith(`${entry}/`))
check(binTargets.length > 0 && binTargets.every(covered), `package.json files must cover every bin target (${binTargets.join(', ')}), or the installed command has nothing to run.`)
check(!files.some((entry) => entry.startsWith('src') || entry.endsWith('.ts')), 'package.json files must not publish TypeScript sources; the artifact is dist/mkdwn.js.')
const produced = ['dist/mkdwn.js', 'dist/THIRD_PARTY_LICENSES.txt']
for (const required of [...(manifestOnly ? [] : produced), 'LICENSE', 'LICENSE.core', 'NOTICE', 'README.md']) {
  check(existsSync(join(root, required)), `${required} is missing — run \`npm run build\`, and read LICENSE.core before shipping a bundle without it.`)
}

const bin = Object.entries(pkg.bin ?? {})
check(bin.length === 1 && bin[0][0] === 'mkdwn', `package.json bin must expose exactly one command named "mkdwn", got ${JSON.stringify(pkg.bin)}.`)

// ---------------------------------------------------------------- the bundle's own shape

const bundlePath = join(root, 'dist', 'mkdwn.js')
if (!manifestOnly && existsSync(bundlePath)) {
  const bundle = readFileSync(bundlePath, 'utf8')
  check(bundle.startsWith('#!'), 'dist/mkdwn.js does not begin with a shebang; an installed `mkdwn` would exit 126.')
  check((bundle.match(/^#!\s*\/usr\/bin\/env node/gm) ?? []).length === 1, 'dist/mkdwn.js carries more than one shebang; only the first is legal.')
  check(!bundle.includes('sourceMappingURL'), 'dist/mkdwn.js carries a source-map reference. A map beside the bundle reconstitutes the proprietary core for anyone with devtools open.')
  // `import ... from "@mkdwn/core"` surviving into the output means the alias did not apply: the
  // published CLI would then ask the registry for a package that does not exist there.
  check(!/from\s*["']@mkdwn\/core["']/.test(bundle) && !/require\(["']@mkdwn\/core["']\)/.test(bundle), 'dist/mkdwn.js still imports @mkdwn/core as an external module. It has to be inlined — the package is not on the public registry.')
  const size = statSync(bundlePath).size
  check(size > 200_000, `dist/mkdwn.js is ${size} bytes, which is too small to contain the markdown pipeline. Something failed to inline.`)
  check(size < 12_000_000, `dist/mkdwn.js is ${(size / 1024 / 1024).toFixed(1)} MiB — bigger than KaTeX plus highlight.js plus markdown-it. Check what got pulled in.`)
}

// A published CLI with runtime dependencies can be broken by its own consumer's tree. The point of
// bundling is that this one has no graph to dedupe, override, or hoist against.
const runtime = Object.keys(pkg.dependencies ?? {})
check(runtime.length === 0, `package.json must publish with no runtime dependencies — @mkdwn/core is proprietary and everything else is inlined. Found: ${runtime.join(', ')}`)

// ---------------------------------------------------------------- release hygiene

const rollPath = join(root, 'dist', 'THIRD_PARTY_LICENSES.txt')
const coreVersion = existsSync(rollPath) ? /Bundled core build: mkdwn-core@([^\s]+)/.exec(readFileSync(rollPath, 'utf8'))?.[1] : undefined
if (!manifestOnly) check(coreVersion !== undefined, 'dist/THIRD_PARTY_LICENSES.txt does not record which mkdwn-core build was bundled. Every published artifact should name its core.')

if (problems.length === 0) {
  process.stdout.write(
    `${manifestOnly ? 'manifest ok' : 'artifact ok'} — ${pkg.name}@${pkg.version}, node ${pkg.engines?.node}, bin ${bin[0][0]}, no runtime deps${manifestOnly ? '' : `, core ${coreVersion}`}\n` +
      `  files: ${files.join(', ')}\n`,
  )
  process.exit(0)
}

process.stderr.write(`dist/mkdwn.js is not publishable:\n\n${problems.map((problem) => `  · ${problem}`).join('\n')}\n\n`)
process.exit(1)
