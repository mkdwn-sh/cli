# Security policy

The canonical policy is served by the site and is what this repository defers to:
[https://mkdwn.sh/.well-known/security.txt](https://mkdwn.sh/.well-known/security.txt)
(contact [`security@mkdwn.sh`](mailto:security@mkdwn.sh), 30 days before disclosure, automated
reports welcome, no tier buys a faster fix).

## What counts as a vulnerability here

This repository holds a client. Report anything where the *client* is the way in:

- A token written where it should not be — `MKDWN_TOKEN` set, the OS keychain asked first, the
  plaintext fallback only used with an announcement on stderr. A silent downgrade is a bug.
- A token reaching a log, an error message, a stack trace, or a URL query string.
- Path traversal in `export` (documents are named by ids and titles that arrive over the network).
- The MCP bridge (`mkdwn mcp`) doing anything other than forwarding one JSON-RPC message per line:
  injecting output onto stdout, answering `tools/list` from a stale cache, or forwarding an `Origin`
  header the endpoint would rightly refuse.
- Anything that makes `mkdwn check` pass on a document the server would refuse — or refuse on one
  the server accepts. Both directions are the same defect: two implementations of one contract.

## What does not

- Quotas, rate limits, abuse handling, the invitation gate, or the sweeper: those live in the
  Worker, which is not in this repository. Report them anyway, through the address above.
- The content of somebody's published document. Documents are public by design when their author
  says so; `/abuse` is the door for that, and it exists in the product.
- A vulnerability in a bundled third-party package. Say which one;
  `dist/THIRD_PARTY_LICENSES.txt` names every package compiled into the artifact you are running,
  with its version.

## Scope and versions

Only the latest published version is supported. `mkdwn version` prints the CLI version, the
contract version, and which `mkdwn-core` build was bundled — include all three in a report, because
several defects are only visible when a client and a server disagree.
