# test-with-core

Tests here **execute** `@mkdwn/core`: they call `prepareDocument()`, count the rules a document
breaks, and check that the CLI renders what the pipeline returned. They cannot run in this
repository alone, because `vendor/mkdwn-core` ships the real declarations and no implementation —
deliberately, so that a missing pipeline is an import error rather than a green run over invented
numbers.

Run them where core is on disk:

```bash
npm run test:full                                  # finds ../mkdwn-core
MKDWN_CORE=/path/to/mkdwn-core npm run test:full   # or name it
npm i --no-save ./mkdwn-core-0.1.0.tgz && npm run test:full
```

The pre-release workflow does exactly that before it publishes, so `npm test` is the
public-checks subset and `npm run test:full` is the contract.
