# Probably Nothing

A toy railway through things that people really did. A child built it out of blocks, blankets and cardboard, in a room of a real house, and says it is the year 2140. Every hall is a real Ethereum block. You read what people left there by holding a torch on it, and in each ride you do one small job with your own hands that shows how something works: a fee, a vote, a price, a promise. Between rides you sit in a den under a bed and answer questions about it all by building real [Envio](https://envio.dev) indexers on a toy television. They run while you ride.

Twelve rides, from August 2015 to the newest block there was, and one more in the morning. It starts as a joke, gets serious, then a little frightening, and ends well.

## Play

```sh
cd games/probably-nothing
pnpm install
pnpm build && pnpm start
```

Then open http://localhost:2140 with sound on. It needs Node 22.18 or later and a browser with WebGL 2.

| | |
| --- | --- |
| Mouse, or a finger | Aims the torch. Hold the light on something to read it |
| Press on a thing and drag | Picks it up, pulls it, or turns it. What moves the story on has a light round it |
| Hold the button on nothing | Lean in |
| Space | Fast gear |
| Esc or P | Brake |
| Enter | Skip a line |
| Arrows or WASD | Aim without a mouse |

Progress is kept in your browser. What anybody says comes up on a card, a little at a time; press it to go on. The terminal in the den has the settings, and can turn that card off. If your system asks for less motion, nothing sways or flickers.

## With and without a token

You don't need a token, an account or a single query. The whole game plays from tape: real blocks, and real runs of every indexer you can build in it. **Don't get a token for this.** A free one lasts 14 days and an organisation gets five, ever.

If you already have one, put it in a file called `.env` in this folder, before or while the game runs:

```sh
ENVIO_API_TOKEN=<your token>
```

Then push the plug in, on the wall by the desk. While it is in, the levels come from the live chain, the head of the chain is the actual head, the lookup page takes any contract address on six chains, and the indexers you build ask HyperSync. The token stays in the server on your computer. The page never asks for it and never sees it, and neither do the indexers.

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

`?day=2021-05-12` opens on a short ride through eight blocks of that day, from about noon UTC. Any day since 30 July 2015 works, on any host: they are in `public/data/days`, a file a month. A day outside the tape gets the one next to it, and is told so. The terminal has it too, under "Any day at all", until the blanket of days hangs behind the player, after the second ride: every patch on it is one of those days, coloured by how much was in its eight boxes. It is knitted out of `public/data/days/blanket.json`, which `pnpm record:days` writes with the rest, and `node scripts/pack-blanket.ts` from the files that are there. The preview that a messenger shows for such a link doesn't name the day, because it comes from a page that is the same for all of them. The text that is sent along does.

### Today's box

`?today` opens on a cardboard box beside the wooden indexer, and once the first ride is done it stands there anyway. In it is one question a day, the same for everybody, with three goes, and the date is the one in UTC. Nothing is fetched or recorded for it: the date picks a shape of question and a day out of `public/data/days`, the same day of the year in an earlier year, and the answer is counted from that. Days that were hard for people are left out. `src/together/todays-question.ts` says where the questions live and how to add one, and `test/todays-question.test.ts` walks three years of them. It counts the boxes somebody has opened, never how many in a row. With `VITE_PLAY_URL` set it is at `/today` too, with a preview of its own.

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
- Everything on a shelf with REAL stamped on its tag.

## What is made up

- The railway, the year and everyone who talks.
- Ines, Lucía and the envelopes. No transfer on the chain is theirs.

## The twelve words

They are a valid wallet phrase, and everybody who plays has them. **Never send anything to that wallet.** Anybody could take it, and somebody will. And never type your own phrase into a window that asks for it.

## How it is put together

| Folder | |
| --- | --- |
| `shared/` | Used by the page and the server. `chapters.ts` has the chapters, their blocks and their questions. `generate.ts` writes the indexer project a player put together, and refuses anything that isn't one |
| `server/` | One local process: serves the page, reads blocks from HyperSync (`hypersync.ts`, `level.ts`), looks up contracts (`dyor.ts`), keeps all of that within a budget (`gate.ts`) and runs indexers with the `envio` CLI (`forge.ts`) |
| `src/` | The page, on three.js: `cabin/` and its terminal, `collapse/` for the ways it all falls down and the crayon cards, `ride/`, `play/` for hands, jobs and the machines they work, `life/` for the toys that live there, `world/` for what things look like, `desktop/` for the first screen, `machine/` for the wooden indexer on a page by itself, `story/` for every word, `together/` for what can be sent to a friend and where links lead, `engine/` for picture, sound and input, `data/backend.ts` for where the data comes from |
| `public/` | Models, light, voices, and the recordings in `public/data` |
| `scripts/` | What fills `public/` |

A level is a range of blocks. `server/level.ts` turns it into halls and the things to read in them. An indexer is a handful of choices, an `IndexerSpec`, that becomes a small project, runs, and reports its progress and its answer. The page asks `./api/status` once. With the plug in, it uses the server for both. If not, it reads the same shapes from `public/data`, which is why `dist/` also works on any static host.

`pnpm dev` plays straight from source. `pnpm test` is fast and needs no network.

## The odd one out

Every ride has one thing in it that doesn't match the rest, with a riddle about it on the wagon: `ODD_ONES` in `src/ride/odd-one.ts` says where it is, `src/story/odd-lines.ts` what is said about it, and `src/cabin/odd-drawings.ts` draws it. All of them happened, and `test/odd-one.test.ts` finds them in the recordings. When a ride is recorded again, that test says which one has to be chosen again. Choose by hand: strangers wrote these.

## How it falls down

`src/collapse/cards.ts` lists every ending. All but one are something that could have gone wrong: doing the wrong thing twice brings the railway down, a cloth falls over the player's eyes, and somebody pushes a folded crayon note in under its hem. From there they go back to shortly before, show somebody, or start again. Cards and score stay.

The note (`src/collapse/note.ts`) is a part of the page over the picture, not a thing in a room. `note-layout.ts` says where everything on it is in a window of any shape and `note-clock.ts` when it opens and when it can be pressed. `note-drawing.ts` draws it, in a worker (`note-studio.ts`), while everything is still coming down. The picture that is sent to a friend is another one: `shared-picture.ts`, one drawing from edge to edge.

To add a card:

1. `src/collapse/cards.ts`: its name in `CardId`, and an entry at the end of `CARDS`. Links hold a card's place in that list, so nothing moves. Clips, count and score follow by themselves.
2. `src/collapse/drawings.ts`: what is drawn on it, in `DRAWINGS`, on paper of `PICTURE.width` by `PICTURE.height`. If it is made up, the free corner for PRETEND in `STAMPED`.
3. `src/collapse/note-layout.ts`: where it is folded, in `FOLDS`. The half that is outside must not give away why it is funny. If its corner would give the story away, it also goes into `NEVER_PEEPS`.
4. `src/collapse/shared-picture.ts`: what goes on beside the drawing, in `BESIDE`. PRETEND has to be above the bottom sixth.
5. `src/collapse/forks.ts`: where it is got, in `FORKS`, or null. A ride that would give the story away also goes into `SPOILS`.
6. Look at the note on `http://localhost:5199/src/collapse/gallery.html?note=tin` while `pnpm dev` runs, in a wide window and in one like a phone, and at the pictures for links without `?note`. Then run `pnpm draw:cards` for those.

To let a ride come down:

1. The first go does something small, and somebody says a line. Both lines go into `TEMPTED` in `src/story/collapse-lines.ts`.
2. The second go: `ride.onFalling?.("cats")` when it starts to come down, so that whoever closes the page now still has the card. Then the ride's own fall, two or three seconds of it.
3. `ride.onCollapse?.("cats")` once that has been seen. The cloth, the note, the save and the way back are done from there. The way back is two halls before the hall the ride is in, so the thing has to be there to be done again.

`src/play/temptations/temptation.ts` does all three for a toy that stands beside the line: it is mentioned once it can be made out, moves once by itself, the wagon waits for whoever takes hold of it, and it can't be done again before the warning has been heard. A new one is a machine in `src/play/machines` that counts its goes, a class in `src/play/temptations` with what becomes of the ride (`tunnel.falls` moves the halls themselves, `torch` turns the wagon's lamp down when all of it comes close), and a line in `index.ts` there. It gets a hall to itself, two halls or more after the one where the job is, so that going back doesn't mean doing the job again.

## The first screen

The page opens on a toy computer that runs Envio OS. It is the television on the desk of the room: press START, and once the room has been drawn the view goes back out of the glass into it.

- `src/story/desktop-words.ts` has every word on it, `src/desktop/things.ts` the icons, `src/desktop/layout.ts` where things are in a window of any shape. An icon more is an entry in `PAPERS`, a drawing in `ICONS` and a place in `ICONS_WIDE`.
- It is one drawing with real buttons over it (`src/desktop/picture.ts`), 4 to 3 like the glass and larger than the window. `src/cabin/out-of-glass.ts` starts the eye where the glass is as large as that, and both take the size from `SEEN`.
- Each block of the button goes to its wagon when one of the `STEPS` has happened, and `src/game.ts` says when with `desktop.reached`. Never let it say anything that hasn't happened.
- It loads before anybody has asked for the game. Import nothing there that brings three.js or `src/story/script.ts`.
- Links to a day, a card, a ride or today's box open on the same screen, with a thing beside the button and words of their own: `entranceFrom` in `src/together/front-door.ts`.

## How it is drawn

- Everything the child made is a drawing: `engine/cartoon.ts` lights it in steps and `engine/raytrace-shaders.ts` puts ink round it. Only the house and garden outside are painted from life.
- The sun does the lighting. `world/daylight.ts` lets it in through the holes a hall has (`world/looks.ts` cuts them), as shafts with dust in them and patches on what they hit, and `world/splash-lights.ts` passes some of that on to the room. Lamps are small and close.
- The player is always indoors. A hall may have holes, never an open roof or a missing wall.
- `pnpm play:jobs [ride]` plays the job of a ride in a browser: done well, not at all, badly, and left halfway.

## Record it again

Only after changing something. The results are committed.

| Command | When | Needs |
| --- | --- | --- |
| `pnpm record:levels [chapter...]` | A chapter's blocks or `server/level.ts` changed | A token |
| `pnpm record:indexers [id...]` | A question changed. `dyor` records the listed contracts that have no recording yet | A token and Postgres |
| `pnpm record:pieces [piece...]` | A piece in `shared/pieces.ts` changed. `reorg` is the toy chain, `new-choirs` the new look-ups | A token and Postgres |
| `pnpm record:tapes [id...]` | One of the small indexers changed | A token and Postgres |
| `pnpm record:days` | Days have passed since the last time. It only asks for the ones that `.cache/days` hasn't got, slowly: all of them take two hours. `--pack` writes the files again without asking. Keep a copy of `.cache/days`: it isn't in git, and `public/data/days` can only be made again from all of it | A token |
| `pnpm record:dolls` | Never, probably | A token |
| `pnpm record:voices <model> <voices>` | A line changed, or an answer somebody says out loud | Python, ffmpeg and the two files that `scripts/record-voices.py` names |
| `pnpm draw:cards [address]` | A card, its words or its drawing changed. Draws the pictures that links show | `pnpm dev` in another window, and Chrome or `BROWSER` |
| `pnpm fetch:models [name...]` | A model was added | |
| `pnpm bake:light [hall\|hub]` | Something moved in `src/world/bounce-plan.ts` | A few minutes |

## Credits

- Scanned models: [Poly Haven](https://polyhaven.com), all CC0. `scripts/fetch-models.ts` lists every one by name.
- The house, the garden and the skies outside: Fürstenstein, Garden Nook and the Qwantani skies from [Poly Haven](https://polyhaven.com), CC0.
- Voices: synthetic, spoken by [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). No real person said any of this.
- Fonts: Barlow Condensed, Courier Prime and IBM Plex Mono (SIL Open Font License), packaged by [Fontsource](https://fontsource.org).
- 3D: [three.js](https://threejs.org) (MIT), and [cannon-es](https://github.com/pmndrs/cannon-es) (MIT) for what falls over.
- Contract sources: [Sourcify](https://sourcify.dev).
