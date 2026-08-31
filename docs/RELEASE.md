# Releasing `@mkdwn/cli`

Maintainer notes. The automation is `.github/workflows/release.yml`; this is the part that cannot be
encoded in YAML because it involves accounts and a secret.

## The shape of it

There are two repositories and one artifact:

| | repository | what it contributes |
| --- | --- | --- |
| Client sources | `mkdwn-sh/cli` (public, Apache-2.0) | argument parsing, HTTP client, credentials, MCP bridge, tests |
| Pipeline | `juanqui/mkdwn-core` (private) | `prepareDocument()`, the rules, rendering, sanitization, read paths, diff |
| Artifact | npm `@mkdwn/cli` | both, compiled into `dist/mkdwn.js`, zero runtime dependencies |

A release therefore needs both checkouts, or a runner that can read the private one.

## One-time setup

1. **npm organisation `mkdwn`.** Public packages under an org are free; the org is what makes
   `npm install @mkdwn/cli` resolve.
2. **2FA on the npm account**, and the publishing access level set to require it. npm refuses to
   publish otherwise.
3. **A fine-grained PAT** (`MKDWN_CORE_TOKEN` in repo secrets) whose only permission is
   *Contents: Read-only* on `juanqui/mkdwn-core`. It never needs write access, and the workflow
   resets the clone's remote so the token does not persist in `.git/config`.
4. **The trusted publisher**, on the npm package (Settings → Trusted Publisher → GitHub Actions):
   owner `mkdwn-sh`, repository `cli`, workflow `release.yml`, allowed actions `npm publish`.
   Note npm's current limitation: a package's **first** version cannot be published over OIDC
   ([npm/cli#8544](https://github.com/npm/cli/issues/8544)), because the publisher form lives on the
   package's settings page and the package does not exist yet.

## Publishing 0.1.0 (the manual bootstrap)

From a machine with both checkouts as siblings, signed in with an account that belongs to the
`mkdwn` org:

```bash
cd ../mkdwn-core && npm install && npm run build && cd -
npm ci
npm run typecheck && npm run test:full && npm run build
node scripts/check-artifact.mjs && node scripts/check-tarball.mjs
npm login                 # web login; 2FA is now mandatory for publishing
npm publish               # publishConfig supplies --access public --provenance
```

Then attach the trusted publisher (step 4 above) and never publish by hand again.

Do **not** create a long-lived bypass-2FA token for this: since August 2026 those cannot manage
packages or trusted-publishing configuration at all, and from around January 2027 they cannot publish.

## Every release after that

```bash
npm version 0.2.0 -m "v%s mkdwn cli"
git push --follow-tags        # the tag is what triggers the workflow
```

`npm version` bumps `package.json`, commits, and tags `v0.2.0`; the workflow refuses to publish if the
tag and the manifest disagree. The version is never hardcoded in the sources — `src/version.ts` reads
it from the manifest, which is what a published CLI must do.

Core's side:

```bash
cd ../mkdwn-core && npm version 0.2.0 && git push --follow-tags
```

Both sides carrying the same number is how `mkdwn version`'s two halves stay comparable. If they must
differ — a CLI-only fix, say — cut the CLI tag against `MKDWN_CORE_REF` pinned to the last core tag,
and the workflow will log which core went in.

## If a release is wrong

npm versions are permanent; the tool is `npm deprecate`:

```bash
npm deprecate "@mkdwn/cli@0.2.0" "broken: <one line a person will read in `npm install` output>"
```

Then publish the fix forward. Never `npm unpublish` a version people may have installed: with no
runtime dependencies there is no transitive graph to break, but there is always somebody's locked
lockfile.

## What the gates are for

| Gate | The failure it exists for |
| --- | --- |
| `check-artifact.mjs` | `private: true`, a scoped package defaulting to *restricted*, `engines` drifting from what the code needs, a bundle that still imports `@mkdwn/core` externally, a source map next to the bundle |
| `check-tarball.mjs` | the original one: `.gitignore` hides `dist/`, so a package with no `files` list publishes 59 files of TypeScript and a `bin` pointing at nothing |
| `vendor-core-types.mjs` + `git diff vendor/` | the declarations in this repo describing a core that no longer exists, so everything typechecks and nothing works |
| `npm run test:full` in CI | running the contract tests against the vendored types-only copy, which cannot execute the pipeline |
