# Probably Nothing

It is the year 2140 and nobody has read the blockchain in a century. You ride a rail cart through an old mine where every hall is a real Ethereum block, and you read what people left there by holding a searchlight on it. Between rides you sit in a warm cabin and answer questions about it all by building real [Envio](https://envio.dev) indexers on an old terminal. They run while you ride.

Twelve chapters, from August 2015 to the block that was made a moment ago.

## Play

```sh
cd games/probably-nothing
pnpm install
pnpm build && pnpm start
```

Then open http://localhost:2140 with sound on. It needs Node 22.18 or later and a browser with WebGL 2.

| | |
| --- | --- |
| Mouse | Aims the lamp. Hold the light on something to read it |
| Hold the mouse button | Lean in |
| Space | Fast gear |
| Esc or P | Brake |
| Enter | Skip a line |
| Arrows or WASD | Aim without a mouse |

Progress is kept in your browser. The terminal in the cabin has the settings, captions included.

## With and without a token

You don't need a token, an account or a single query. The whole game plays from tape: real blocks, and real runs of every indexer you can build in it. **Don't get a token for this.** A free one lasts 14 days and an organisation gets five, ever.

If you already have one, put it in a file called `.env` in this folder, before or while the game runs:

```sh
ENVIO_API_TOKEN=<your token>
```

Then push the plug in, on the skirting board in the cabin. While it is in, the levels come from the live chain, the head of the chain is the actual head, the lookup page takes any contract address on six chains, and the indexers you build ask HyperSync. The token stays in the server on your computer. The page never asks for it and never sees it, and neither do the indexers.

Everything live goes through one gate in that server (`server/gate.ts`). It asks at most 30 questions a minute, keeps the answers about old blocks in `.cache/`, and makes everybody wait when HyperSync says so. A big indexer, such as the kittens, then takes a few minutes. When the token goes stale, or the chain is silent for 20 seconds, the recording takes over.

With Postgres and no token, the small indexers still run for real, on what HyperSync once answered them (`tapes/`).

Indexers write to Postgres if there is one, and to memory if not. This one matches the defaults:

```sh
docker run -d -p 5433:5432 -e POSTGRES_PASSWORD=testing -e POSTGRES_DB=envio-dev postgres:17
```

| Variable | Default | |
| --- | --- | --- |
| `ENVIO_API_TOKEN` | none | Makes live mode possible. The same as in `.env` |
| `PROBABLY_NOTHING_REQUESTS_PER_MINUTE` | `30` | How much of your rate limit the game may use. Envio publishes no number for free tokens, so this is a careful guess. A third is kept for the levels and the head |
| `PORT` | `2140` | |
| `ENVIO_PG_HOST`, `ENVIO_PG_PORT` | `localhost`, `5433` | |
| `ENVIO_PG_USER`, `ENVIO_PG_PASSWORD`, `ENVIO_PG_DATABASE` | `postgres`, `testing`, `envio-dev` | Each indexer gets a schema of its own, `pn_<id>` |
| `PROBABLY_NOTHING_OFFLINE=1` | | No plug, whatever the token, and no heartbeat |
| `PROBABLY_NOTHING_STORAGE=memory` | | Keeps indexers in memory despite Postgres |

Adding `?recorded` to the address plays without the server, for one tab.

## Take an indexer home

What you build on the terminal is an ordinary HyperIndex project in `indexers/<id>`. Copy it out of the game and it is yours:

```sh
cp -r indexers/kitties-110 ~/kitties
cd ~/kitties
pnpm install
ENVIO_API_TOKEN=<your token> pnpm dev
```

`pnpm dev` starts its database in Docker. The folder is written afresh each time the game builds that indexer, so make your changes in the copy.

## What is real

- Every block, transaction, amount and miner's note. They are read from the chain with HyperSync, and everything you can read carries the hash of its transaction or block, to look up.
- Every answer. An indexer counted it, and the test suite holds the recorded ones.
- The history: the DAO, the kittens, the yam, the peg, the exchange, the weekend, the letters.

## What is made up

- The mine, the snow, the year and everyone who talks.
- Ines, Lucía and the envelopes. No transfer on the chain is theirs.

## The twelve words

They are a valid wallet phrase, and everybody who plays has them. **Never send anything to that wallet.** Anybody could take it, and somebody will. And never type your own phrase into a window that asks for it.

## How it is put together

| Folder | |
| --- | --- |
| `shared/` | Used by the page and the server. `chapters.ts` has the chapters, their blocks and their questions. `generate.ts` writes the indexer project a player put together, and refuses anything that isn't one |
| `server/` | One local process: serves the page, reads blocks from HyperSync (`hypersync.ts`, `level.ts`), looks up contracts (`dyor.ts`), keeps all of that within a budget (`gate.ts`) and runs indexers with the `envio` CLI (`forge.ts`) |
| `src/` | The page, on three.js: `cabin/` and its terminal, `ride/`, `world/` for what things look like, `story/` for every word, `engine/` for picture, sound and input, `data/backend.ts` for where the data comes from |
| `public/` | Models, light, voices, and the recordings in `public/data` |
| `scripts/` | What fills `public/` |

A level is a range of blocks. `server/level.ts` turns it into halls and the things to read in them. An indexer is a handful of choices, an `IndexerSpec`, that becomes a small project, runs, and reports its progress and its answer. The page asks `./api/status` once. With the plug in, it uses the server for both. If not, it reads the same shapes from `public/data`, which is why `dist/` also works on any static host.

`pnpm dev` plays straight from source. `pnpm test` is fast and needs no network.

## Record it again

Only after changing something. The results are committed.

| Command | When | Needs |
| --- | --- | --- |
| `pnpm record:levels [chapter...]` | A chapter's blocks or `server/level.ts` changed | A token |
| `pnpm record:indexers [id...]` | A question changed. `dyor` records the listed contracts that have no recording yet | A token and Postgres |
| `pnpm record:pieces [piece...]` | A piece in `shared/pieces.ts` changed. `reorg` is the toy chain, `new-choirs` the new look-ups | A token and Postgres |
| `pnpm record:tapes [id...]` | One of the small indexers changed | A token and Postgres |
| `pnpm record:dolls` | Never, probably | A token |
| `pnpm record:voices <model> <voices>` | A line changed, or an answer somebody says out loud | Python, ffmpeg and the two files that `scripts/record-voices.py` names |
| `pnpm fetch:models [name...]` | A model, surface or sky was added | |
| `pnpm bake:light [hall\|hub]` | Something moved in `src/world/bounce-plan.ts` | A few minutes |

## Credits

- Models, surfaces and skies: [Poly Haven](https://polyhaven.com) and [ambientCG](https://ambientcg.com), all CC0. `scripts/fetch-models.ts` lists every one by name.
- Voices: synthetic, spoken by [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). No real person said any of this.
- Fonts: Barlow Condensed, Courier Prime and IBM Plex Mono (SIL Open Font License), packaged by [Fontsource](https://fontsource.org).
- 3D: [three.js](https://threejs.org) (MIT), with [N8AO](https://github.com/N8python/n8ao) (CC0).
- Contract sources: [Sourcify](https://sourcify.dev).
