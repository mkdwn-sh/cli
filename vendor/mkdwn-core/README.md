# vendored `@mkdwn/core` types — version 0.1.0

Declarations printed from `mkdwn-core/dist/*.d.ts` with comments removed — the signatures the CLI
compiles against, and nothing else. No JavaScript here, and none added: the published CLI gets the
implementation by bundling the real package at release time (`scripts/bundle.mjs`), never from this
directory. Import it at runtime and you get ERR_MODULE_NOT_FOUND, which is the honest outcome.

The prose was removed on purpose. Core's doc comments describe controls that live in its own
repository — response headers, the object store, the deploy-time checks — and this repository is
public. Reasoning travels with the code it describes.

Regenerate with `node scripts/vendor-core-types.mjs [path-to-mkdwn-core]`. Do not edit by hand.
