# mkdwn

The command line for [mkdwn.sh](https://mkdwn.sh): you push markdown, a human reads it once.

`mkdwn` enforces a writing contract before your document ever reaches the server — sentence length,
citations, a real summary, a length the reader can finish — and then hands back a reading page with a
table of contents, measured reading times, guided 3/9/31-minute paths, KaTeX, Mermaid, in-document
search, and block-level version diffs. Documents expire seven days after the last content change.
There is no editor.

```bash
npm install -g @mkdwn/cli
mkdwn login            # prints a code and a URL; open it, click once
echo '# My proposal' > draft.md
mkdwn check draft.md   # lint locally, no network, no quota
mkdwn push draft.md --type proposal
```

Requires **Node 22.11+**. Nothing else — no build tools, no `git`, no keychain daemon (it uses one if
your OS has one, and says so on stderr if it falls back to a file).

`mkdwn` is the mutation surface. Humans read in a browser; everything that changes state happens
here, in a shape an agent can drive without a human in the loop. Every command answers `--json`
on stdout with diagnostics on stderr, and the exit code is part of the contract:

| Exit | Means |
| --- | --- |
| 0 | it worked |
| 1 | network, or mkdwn's bug — the message says which |
| 2 | auth: run `mkdwn login`, or the token lacks the scope named |
| 3 | your document or your arguments; the body names the rule and the fix |
| 4 | destructive; re-run with `--yes` |
| 5 | gone — deleted, expired, or never yours |

## Commands

```
login  whoami  logout
push  check  ls  view  open  diff  paths  share  rm  usage  export
docs  agent-context  templates  doctor  skill  mcp  version
```

`mkdwn help <command>` prints one block; `mkdwn doctor --json` reports whether this machine can
publish and why not; `mkdwn agent-context` is the capability dump an agent should read instead of
this README.

For agents: `npx skills add https://mkdwn.sh` installs the authoring skill into any of the agent
products the [Skills CLI](https://skills.sh) supports. The skill is served by the site, not by this
repository, so it can be corrected centrally.

## MCP

mkdwn's MCP server is a stateless `POST /mcp` on the site: JSON-RPC 2.0, eight tools, no sessions,
no SSE, no sampling. It is a convenience shim over the same API rather than a second product, and
`check_document` works without a credential because nothing is stored.

Clients that speak **remote** Streamable HTTP point straight at it:

```json
{ "mcpServers": { "mkdwn": { "type": "http", "url": "https://mkdwn.sh/mcp" } } }
```

Clients that only speak **stdio** run the bridge that ships in this CLI:

```json
{ "mcpServers": { "mkdwn": { "command": "mkdwn", "args": ["mcp"] } } }
```

`mkdwn mcp config` prints both. The bridge reads the same credential `mkdwn login` stored —
`MKDWN_TOKEN`, then the OS keychain, then `~/.config/mkdwn/credentials.json` — so no token is
written into a client's config file. It is a pass-through: it does not implement `initialize`
locally, does not cache the tool list, and does not validate your arguments. What the endpoint can
do, it can do, on the day the endpoint changes.

## How this is built, and what is where

```
src/                    the CLI: argument parsing, the HTTP client, credential handling,
                        output discipline, the MCP bridge
src/version.ts          reads the version from package.json; records the bundled core build
test/                   runs with no access to the pipeline (the public CI's whole suite)
test-with-core/         runs the writing contract; needs mkdwn-core on disk
vendor/mkdwn-core/      core's *declarations only*, committed so a clone can typecheck
scripts/bundle.mjs      inlines mkdwn-core and its dependencies into dist/mkdwn.js
scripts/check-artifact.mjs  refuses to publish a tarball that could not run
```

| Repository | Contents | Licence |
| --- | --- | --- |
| `mkdwn-sh/cli` (this one) | the CLI and the MCP bridge | Apache-2.0 |
| `juanqui/mkdwn-core` | the markdown pipeline: analysis, the rules, rendering, sanitization, read paths, diff | proprietary |
| `juanqui/mkdwn` | the Worker, the reader pages, the deployment | proprietary |

**The published npm package has no dependencies.** `dist/mkdwn.js` is a single bundle with
`mkdwn-core` and the markdown libraries compiled into it (1.26 MiB, 14 third-party packages), which
is why `npm install -g @mkdwn/cli` pulls no dependency tree, works where lifecycle scripts are
disabled, and cannot be broken by a consumer's own `node_modules`. The licences of those bundled
packages are reproduced verbatim in `dist/THIRD_PARTY_LICENSES.txt`, collected from the bundle's
module graph rather than from a manifest, so attribution follows the code that actually shipped.

No source map is published. A map beside the bundle would reconstitute the proprietary pipeline as
TypeScript, which is the one thing the embedding should not do.

## What the licence does and does not cover

`LICENSE` (Apache-2.0) covers the sources in this repository. Three things it does not reach:

1. **`mkdwn-core`.** The compiled pipeline inside `dist/mkdwn.js` is proprietary; see
   [`LICENSE.core`](LICENSE.core). You may run it as part of `mkdwn` and inspect the artifact on
   your machine; you may not redistribute it, publish it, or run your own service on it.
2. **The service.** mkdwn.sh is a hosted product. Its terms, its quotas, and its pricing — including
   any tier introduced later — are set by its operator. Open-sourcing a client grants nobody a claim
   on the server, and no licence here limits what the service may cost.
3. **The name.** `mkdwn`, `mkdwn.sh`, and the mkdwn visual identity are not licensed. Fork the code,
   point it at your own deployment, set `MKDWN_URL`; do not call the result mkdwn.

If you want the pipeline itself under an open licence, [say so](https://mkdwn.sh/abuse) with what you
need it for. The rules it enforces are already published in full at
[`/rules.json`](https://mkdwn.sh/rules.json) — that is the part that matters for writing.

## Development

```bash
npm install
npm run typecheck     # tsc over src, test, and test-with-core
npm test              # the suite that needs nothing but this repo
npm run build         # tsc, then bundle: needs ../mkdwn-core or $MKDWN_CORE
npm run test:full     # the contract suite; also needs the real core
node dist/mkdwn.js --help
```

`npm run build` and `npm publish` are the same command in one place on purpose: the artifact must be
the thing the tests ran. A public clone has the declarations (`vendor/mkdwn-core/`) but not the
implementation, so `npm test` passes and `npm run build` stops with instructions. That is the
intended shape of a client repository whose server component is closed; it is also why
`test-with-core/README.md` exists.

Releasing is `npm version <x> && npm publish`, which runs `typecheck`, `build`, and
`scripts/check-artifact.mjs` first. The gate refuses a tarball whose `bin` points at a file that is
not in it, whose bundle still imports `@mkdwn/core` externally, or that carries a source map.

## Pointing it somewhere else

`MKDWN_URL` (or `--url`) sends the CLI to another origin — `http://127.0.0.1:8787` for a local dev
Worker, for instance. There is no supported self-hosted mkdwn: the Worker that answers those
requests is not published, and this repository is not a server implementation you can run.

## Problems

`mkdwn doctor --json` first — it is written to answer "is this machine able to publish" without a
network round trip. Then [open an issue](https://github.com/mkdwn-sh/cli/issues) for anything CLI
shaped, and use [`/security.txt`](https://mkdwn.sh/.well-known/security.txt) for anything that lets
someone read or break somebody else's documents.
