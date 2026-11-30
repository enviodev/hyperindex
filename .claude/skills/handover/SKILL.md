---
name: handover
description: >-
  Use when asked for a handover plan or spec: a design or investigation that a
  fresh session will implement, given as a markdown block.
---

# Handover plan

A markdown block the maintainer pastes into a new session that has none of this conversation. Base it on current `main`.

## Sections, in this order

- **Why**: the problem and its evidence (the issue link, a measurement, the line that is wrong).
- **Goal**: the rule that holds after the change, in a sentence or two.
- **Reproduce first**: the test to write before touching source, at which rung, and that it must fail on `main`.
- **Change**: the files in the order to edit them, Rust first, and what gets deleted.
- **Decided**: the choices already made and why, and the known costs accepted, so the new session doesn't reopen them.
- **Not in scope**: what to leave alone, and the side findings that are later pull requests.
- **Verify**: the commands to run and what each must show.
- **Unresolved questions**: only what is the maintainer's to answer. Aim for none.

## Rules

- Extremely concise. Sacrifice grammar. No history of how the design was reached.
- Name every file and function by its real path: the new session can't ask what you meant.
- One pull request per plan. Two tracks are two plans.
- Say which skill finishes the work, normally `prod-ready` once the change is built.
