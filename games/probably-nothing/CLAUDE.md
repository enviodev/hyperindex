# Probably Nothing

The guide for whoever changes this game, people and agents. What it is and how to play is in `README.md`, how to host it in `docs/HOSTING.md`.

## Rules of the game

- Nobody is left confused: what is there to do can be seen, and every word is plain. Jokes live in the world, not in explanations.
- It is a cosy world of toys. Nobody in it is alive, and no person is drawn in it either: who speaks, acts or hangs on a wall is a doll, a robot or an animal. A thing gets a face only when it needs one.
- What it says about the real world is true, and has a source. Look it up, don't remember it.
- Companies are nodded to with our own drawings, never with their logos. A living person is never named.
- It asks for no wallet, coin, account or sign-in, counts nothing, and loads nothing from another host.
- Less movement, no sound, no mouse and a small screen are ways to play it, not special cases.

## A change

- A bug starts with a test that fails. A test checks the whole value with one assert.
- Names say what the thing does, spelled out. A comment is for what the code can't show: a constraint, or a quirk of something we don't own.
- Code that is replaced is deleted in the same change, and documents that it makes stale are mended.
- Never print or commit `ENVIO_API_TOKEN`. It belongs in `.env`.

## Check it

- `pnpm test`, or one file: `pnpm vitest run test/<name>.test.ts`. `npx tsc --noEmit` for the types.
- `pnpm test:model` plays every ride in plain code, and works out what is seen without a browser. Prove a change there before you reach for a picture.
- `pnpm test:whole` plays the built game in a browser.
- A changed line needs its voice again, and a changed card its picture: "Record it again" in `README.md`.
