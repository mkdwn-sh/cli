// Ask npm what it would actually put in the tarball, and refuse if the answer is not this list.
//
// `check-artifact.mjs` proves the manifest is right. This proves the packer agrees with it — the
// difference matters because npm consults `.gitignore` when `files` is absent, and because the
// original shape of this repository was a workspace whose `dist/` was gitignored: `npm pack` there
// produced 59 files of TypeScript source and no runnable entry. Nothing in a manifest review catches
// that. Only opening the box does.
//
// Run it where the bundle exists (the release workflow). In a public clone there is no `dist/`, and
// `npm run check:packaging` is the check that applies.

import { execFileSync } from 'node:child_process'

const REQUIRED = ['package.json', 'dist/mkdwn.js', 'dist/THIRD_PARTY_LICENSES.txt', 'LICENSE', 'LICENSE.core', 'NOTICE', 'README.md']
// The tarball is an artifact, not a source dump. Anything in here would be a build step that leaked
// the repository layout into the published package — or a source map, which is its own problem.
const FORBIDDEN = [/^src\//, /^test(-with-core)?\//, /^scripts\//, /\.ts$/, /\.map$/, /\.tsbuildinfo$/, /^vendor\//]

// npm has returned both a bare object and a one-element array across majors; accept either rather
// than reporting a missing file when the real failure was reading the envelope.
const parsed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
const report = Array.isArray(parsed) ? (parsed[0] ?? {}) : parsed
const paths = (report.files ?? []).map((entry) => entry.path)
const unpacked = report.unpackedSize ?? 0
const missing = REQUIRED.filter((required) => !paths.includes(required))
const leaked = paths.filter((path) => FORBIDDEN.some((pattern) => pattern.test(path)))

if (missing.length > 0 || leaked.length > 0) {
  process.stderr.write(
    `the published tarball is wrong.\n\n` +
      (missing.length > 0 ? `  missing: ${missing.join(', ')}\n    → \`npm run build\` did not run, or package.json "files" does not name the bundle.\n` : '') +
      (leaked.length > 0 ? `  should not ship: ${leaked.join(', ')}\n    → sources, tests, or maps do not belong in an installed CLI.\n` : '') +
      `\n  contents: ${paths.join(', ')}\n\n`,
  )
  process.exit(1)
}

if (paths.length !== REQUIRED.length) {
  process.stderr.write(`unexpected extra files in the tarball (${paths.length} entries, ${REQUIRED.length} expected): ${paths.filter((path) => !REQUIRED.includes(path)).join(', ')}\n`)
  process.exit(1)
}

process.stdout.write(`tarball ok — ${paths.length} entries, ${(unpacked / 1024 / 1024).toFixed(2)} MiB unpacked: ${paths.join(', ')}\n`)
