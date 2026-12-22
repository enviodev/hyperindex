---
name: prod-ready
description: >-
  Use when asked to prepare a change for production, make it prod ready, clean
  it up and simplify it, do a final critical review, or give a readiness
  overview of a branch or pull request.
---

# Prod-ready

The maintainer ends most changes with the same ask: review the change, improve what is worth improving, prove from outside that it works, and show an overview to judge readiness from. These are the steps. Work through all of them without stopping to ask.

## 1. Review the diff against `main`

- Read every line of `git diff origin/main...HEAD` and ask whether the change works without it. Delete what it doesn't need: a guard for a case something else rules out, an alias that adds nothing, dead code, unused types and externals, a new log or metric where an existing one would do.
- Look for the simpler shape: logic that belongs in Rust, a smaller napi surface, a name that says what the thing does, text a user reads that still uses internal words, a user skill line that explains an error the error message should explain itself.
- An improvement is worth doing when it makes the change smaller, clearer or more correct. Do those. List the ones you left, with why.
- Repeat until a pass finds nothing.

## 2. Verify from outside

- The change has a test that fails on `main` and passes here, at the highest rung that reproduces (the `testing` skill). Watch it fail on `main`.
- A test proves something only if a bug fails it. Plant the bugs the tests claim to catch, one at a time, in a worktree outside the repo, so a planted bug is never committed:

```bash
git worktree add --detach ../hyperindex-planted HEAD && cd ../hyperindex-planted && pnpm install
```

  Its first test run builds the addon from scratch, about five minutes. A bug no input from outside can tell from correct code is a finding to report, not a test to write.
- Then try to break it from outside with inputs next to the tested ones: another ecosystem, the other spelling, the empty case, through a scratch test or the real `envio` on a throwaway project. What breaks is a finding: fix it when this change caused it or it is the same class of bug in the same file, and ask about it otherwise, once, with the other questions for the maintainer.
- A change to fetching or to a hot loop is measured, not argued: open-indexer-benchmark cases on old `main`, current `main` and the branch, several runs each, because a HyperSync source is not deterministic. Reset storage before each run you compare (`envio local db-migrate setup`): `envio start` resumes an existing schema.
- Locally run the test files the change touches, each whole. The full suite is CI's: wait until it is green on the head commit.

## 3. Bring the pull request up to date

- Merge `main` if it conflicts. Fix the review comments worth fixing, as clean changes rather than patches, and reply on every thread.
- Rewrite the description for what the change is now: behaviour a user would notice, every new metric, env var, exported type, log line and config key, and how it was verified.

## 4. The overview page

- One page, written whole after the steps above and published once. Recompute every number against current `main`.
- It opens with a readiness verdict. Then: what changed and why, drawn where a mechanism is involved; behaviour changes; the decisions you made that the maintainer should know; the decisions that are theirs, each with options and your recommendation; costs accepted; how it was verified.

## Done

- Yours, without asking: everything above.
- The maintainer's: a behaviour change, a public name, a default, scope, splitting or folding the pull request. Ask these together, once, each with its concrete case.
- Done is steps 1 to 4 with those questions asked. Readiness is the maintainer's judgment and merging is theirs: don't wait for either, and never merge.
