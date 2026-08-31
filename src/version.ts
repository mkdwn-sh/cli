import { createRequire } from 'node:module'

/**
 * The CLI's version, in one place.
 *
 * It used to be a literal. There were three of them: `CLI_VERSION` in `commands/meta.ts`, the
 * `mkdwn-cli/0.1.0` in the User-Agent, and `/v1/spec`'s own `version` on the server. Two of the
 * three were the client's claim about itself, and a release that bumped `package.json` and forgot
 * one of them made `mkdwn version` report a number that was not the number `npm ls -g` reported —
 * in the one command whose entire job is to settle which build you are holding.
 *
 * So: read the manifest. `../package.json` resolves from `dist/` in a checkout *and* from
 * `node_modules/@mkdwn/cli/dist/` after a global install, because npm always ships `package.json`
 * in the tarball. The bundle keeps the same depth (`dist/mkdwn.js`), so the one path works for
 * dev, for the release bundle, and for an installed binary.
 */

/** Injected by `scripts/bundle.mjs` from the real `@mkdwn/core` manifest. Absent in a source build. */
declare const __MKDWN_CORE_VERSION__: string | undefined

function manifestVersion(): string {
  try {
    const pkg = createRequire(import.meta.url)('../package.json') as { version?: unknown }
    if (typeof pkg.version === 'string' && pkg.version.length > 0) return pkg.version
  } catch {
    // No readable manifest: a stripped single-file binary, or a direct `node src/main.ts` run.
    // Report that rather than a version, because a wrong version is worse than an admitted unknown.
  }
  return '0+unknown'
}

export const CLI_VERSION: string = manifestVersion()

/**
 * Which `mkdwn-core` this artifact was bundled from, or null when it was not bundled.
 *
 * This is the version-skew witness. `mkdwn check` runs core locally; the server runs its own copy.
 * When a release publishes the CLI without redeploying the Worker — or the other way round — the two
 * disagree about a document, and the only person who can diagnose that is the one holding both. So
 * both halves are printed by `mkdwn version`, and the monorepo's e2e asserts the server's rule count
 * equals this build's.
 */
export const CORE_BUILD: string | null = typeof __MKDWN_CORE_VERSION__ === 'string' ? __MKDWN_CORE_VERSION__ : null

/** Sent on every request. Servers log it; make it identify the client and its runtime. */
export const USER_AGENT = `mkdwn-cli/${CLI_VERSION} node/${process.versions.node}`
