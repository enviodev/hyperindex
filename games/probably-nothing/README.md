# Probably Nothing

Everybody says blockchain is probably nothing, so GM-9 and you ride back through its history on a toy train to see for yourselves, while a too friendly Helpline on the telephone keeps after your twelve secret words. The train runs through halls of blocks, blankets and cardboard, in a forest. The screen on the wagon runs back to the year you are in. Beside the line, rubber ducks act out what happened in that year, drawn from reports and marked with their own day. In between, every hall is a real Ethereum block. You read what people left there by holding a torch on it, and in each ride you do one small job with your own hands that shows how something works: a fee, a vote, a price, a promise. One ride runs into the next. Now and then you sit in a den under a bed, and twice you answer a question about it all by building a real [Envio](https://envio.dev) indexer on a wooden machine. From START to the good ending it takes about twenty minutes.

Twelve rides, from August 2015 to the newest block there was, and one more in the morning. It starts as a joke, gets serious, then a little frightening, and ends well.

## Play

```sh
git clone https://github.com/enviodev/probably-nothing
cd probably-nothing
pnpm install
pnpm build && pnpm start
```

Then open http://localhost:2140 with sound on. It needs Node 22.18 or later and a browser with WebGL 2.

| | |
| --- | --- |
| Mouse, or a finger | Aims the torch. Hold the light on something to read it |
| Press on a thing | One click or tap is enough for a handle, a button and most toys. Dragging works too. What moves the story on has a light round it |
| Rest on something to read | The view comes closer by itself, and goes back when you look away |
| Click or tap it | It stays close until the next click |
| Look ahead | The wagon rolls on, softly at first. It stops by itself for a job, for the mirror and at the end of the line |
| Look at a thing | It rolls up to that and stands, for as long as you look. It also stands while the mouse is on the wagon |
| Hold a finger on something | The torch goes there, the view comes closer, and the wagon stands. Both go along with the finger. Let go, and all of it goes back. A tag comes close enough to read its small print |
| Look round | All the way, with the mouse at the edge of the picture, or a finger that slides. The torch comes after, a little late. The wagon rolls back while you look back |
| W, Up or Space, and S or Down | On to the next thing, again for faster, and stand still or go back. Moving the mouse gives the wagon back to your eyes |
| Mouse wheel | Rolls the wagon a little on or back |
| The television on the wagon, or Esc or P | The settings |
| Enter | Skip a line. While the light is on a thing: press it |
| A, D, R and F, or Left and Right | Aim without a mouse |
| E or Shift | Takes or presses what the light is on |
| Tab | From button to button, on the first screen and on cards |

What is done stays done when you go back.

Progress is kept in your browser. What anybody says comes up on a card, a little at a time; press it to go on. The settings are on the first screen, on the computer in the room (Esc opens them there), and on the wagon's television: sounds, voices, picture, less movement, blur far things, subtitles. "Forget everything", a small button there, asks once and then begins a whole new game. If your system asks for less motion, nothing sways or flickers until you say otherwise.

## With and without a token

You don't need a token, an account or a single query. The whole game plays from tape: real blocks, and real runs of every indexer you can build in it. **Don't get a token for this.** A free one lasts 14 days and an organisation gets five, ever.

If you already have one, put it in a file called `.env` in this folder, before or while the game runs:

```sh
ENVIO_API_TOKEN=<your token>
```

Then push the plug in, on the wall by the desk. While it is in, the levels come from the live chain, the head of the chain is the actual head, the telephone book in the room takes any contract address on Ethereum, and the indexers you build ask HyperSync. The token stays in the server on your computer. The page never asks for it and never sees it, and neither do the indexers.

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

`?day=2021-05-12` opens on a short ride through eight blocks of that day, from about noon UTC. Any day since 30 July 2015 works, on any host: they are in `public/data/days`, a file a month. A day outside the tape gets the one next to it, and is told so. After the second ride the blanket of days hangs behind the player: every patch on it is one of those days, coloured by how much was in its eight boxes. It is knitted out of `public/data/days/blanket.json`, which `pnpm record:days` writes with the rest, and `node scripts/pack-blanket.ts` from the files that are there. The preview that a messenger shows for such a link doesn't name the day, because it comes from a page that is the same for all of them. The text that is sent along does.

### Today's box

`?today` opens on a cardboard box beside the wooden indexer, and once the first ride is done it stands there anyway. In it is one question a day, the same for everybody, with three goes, and the date is the one in UTC. Nothing is fetched or recorded for it: the date picks a shape of question and a day out of `public/data/days`, the same day of the year in an earlier year, and the answer is counted from that. Days that were hard for people are left out. `src/together/todays-question.ts` says where the questions live and how to add one, and `test/todays-question.test.ts` walks three years of them. It counts the boxes somebody has opened, never how many in a row. With `VITE_PLAY_URL` set it is at `/today` too, with a preview of its own.

## Take an indexer home

What you build on the wooden machine is an ordinary HyperIndex project. Behind its little door, once it has the answer, is a button that downloads it. When the game runs on your own computer, it is also in `indexers/<id>`: copy it out of the game and it is yours:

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
- What a tag on a shelf says happened. The tags are jokes of ours, in `src/story/hidden-gems.ts`, and beside each one about the real world is where that is written.

## The rubber ducks

Everybody beside the line is a plain rubber duck without clothes, and only its colour says who it is: a word that everybody here uses and nobody explains, such as bear, bull, whale or crab (`src/life/ducks.ts`). Whoever touches one hears it squeak, and GM-9 says what the word means (`src/story/duck-words.ts`). In the years in which people lost what they had, all of them are yellow. Whatever a duck gets comes from another duck or over the counter of a shop, never out of a wall.

## What is made up

- The train, GM-9, the Helpline, and everything they say.
- The rubber ducks beside the line. What they do was reported, how they look is ours, and nothing they hold is on the chain.
- The red hall and the green one after it. Nothing fell or rose in those two blocks.
- Ines, Lucía and the envelopes. No transfer on the chain is theirs.

## The twelve words

The Helpline asks for twelve secret words, as people do who are after a wallet. The game never gives anybody any, never asks for a wallet, and keeps nothing of what is typed into that window. **Never type your own phrase into a window that asks for it.**

## How it is put together

| Folder | |
| --- | --- |
| `shared/` | Used by the page and the server. `chapters.ts` has the chapters, their blocks and their questions. `generate.ts` writes the indexer project a player put together, and refuses anything that isn't one |
| `server/` | One local process: serves the page, reads blocks from HyperSync (`hypersync.ts`, `level.ts`), looks up contracts (`dyor.ts`), keeps all of that within a budget (`gate.ts`) and runs indexers with the `envio` CLI (`forge.ts`) |
| `src/` | The page, on three.js: `cabin/` for the room, `collapse/` for the ways it all falls down and the crayon cards, `ride/`, `play/` for hands, jobs and the machines they work, `life/` for the toys that live there, `world/` for what things look like, `toys/` for the forgotten toys and the masks, `desktop/` for the first screen, `machine/` for the wooden indexer on a page by itself, `story/` for every word, `together/` for what can be sent to a friend and where links lead, `engine/` for picture, sound and input, `data/backend.ts` for where the data comes from |
| `public/` | Models, light, voices, and the recordings in `public/data` |
| `scripts/` | What fills `public/` |

A level is a range of blocks. `server/level.ts` turns it into halls and the things to read in them. An indexer is a handful of choices, an `IndexerSpec`, that becomes a small project, runs, and reports its progress and its answer. The page asks `./api/status` once. With the plug in, it uses the server for both. If not, it reads the same shapes from `public/data`, which is why `dist/` also works on any static host.

`pnpm dev` plays straight from source. `pnpm test` is fast and needs no network.

## The job of a ride

Every ride has one job, at a toy for a two-year-old. It is understood from its shape, done in 5 to 20 seconds and can't be failed, and what is done with it is what the ride is about.

| Ride | Toy | What it shows |
| --- | --- | --- |
| genesis | Shape sorter | Only what fits gets in, and nobody gets it out again |
| dao | Marble tower | A machine does what its rules say: one ball, paid three times |
| kitties | Scales | When it's full, whoever pays most goes first |
| defi | Hammer bench | The fewer lemons are left, the more each one costs |
| jpegs | Stamp | Anybody can have the picture. The gold label is yours |
| peg | Knob puzzle | A promise needs something real behind it |
| merge | Magnet train | They changed the engine while it moved |
| halt | Pull-along duck | The shop had the duck. All he had was the string |
| weekend | Roly-poly coin | The dollars were there on Monday |
| letters | Bead maze | Everybody sees it pass, and only the right door opens |
| head | Jack-in-the-box | Read it all once, and every answer is ready |
| locks | Latch board | With nobody in charge, you ask everybody |
| morning | The square hole, once more | The next box is empty until somebody does something |

- `src/play/quest.ts` runs them: where the wagon stops, what comes next, help for whoever is stuck, and going on without it. Whoever touches nothing sees the yellow duck do it, who sits on the television of the wagon from the first metre. The wagon waits until it is done.
- A job is a file in `src/play/jobs`, and nearly all of them are one machine on a tray (`tray-job.ts`). The machines are in `src/play/machines`. Each has `open`, `next`, `finish` and mostly `applaud`, and draws nothing that isn't in the project's own shapes. Only people and animals have faces.
- Wrong goes are part of it. The round block really is tried in the square hole, and the peg people watch (`jury.ts`). Nothing that somebody does ends it or takes anything away.
- Every word is in `src/story/job-lines.ts`. `why` is said first: who wants what, and why, in at most 18 words. Then `what` is on the slip, in at most 12. What it meant about the real event is `so` in `src/story/pages.ts`, and `found` is the same in six words: it is held up with applause and stands on the shelf in the room, under WAS IT NOTHING? peg, halt and weekend have no `evidence` number and `isQuiet`, so nobody claps: people lost money there.
- `src/play/hands.ts` is the hand. One tap does what a handle is for, and a drag does it too. A piece is dragged, or tapped, and then goes to its first socket by itself. `snapsWithin` pulls in what is held close enough.

## The envelope

`?envelope`, or "The envelope" in the settings of the first screen, opens three chapters of their own, beside the whole story, so that both can be played and compared. Ines hands over $100 for her mother, it rides on the wagon beside the duck, and what is left of it is what her mother opens.

- `src/envelope/journey.ts` holds every rule: what is offered at the four stops, what each choice costs, and what her mother can do with the rest. Nothing in it is drawn, and `test/envelope.test.ts` plays it through.
- At a stop the envelope goes from the wagon into one of two or three booths. The notebook answers one question at each stop, and never says what is best. Nobody chooses for the player.
- `src/envelope/chapters.ts` puts it on the rides of 2017, 2020 and 2022 as a `Tale` (`src/ride/tale.ts`): other lines, jobs and an ending among the same scenes, without temptations and little things.
- It is kept in memory only. The rides don't count as ridden, and opening the page again starts over.
- `pnpm test:whole story-envelope` takes it to her mother in three ways, by mouse and by touch.

## The storyteller

GM-9 stands to the right of the television and says what there is to say. `src/world/gm9.ts` is his body: the block that he speaks out of never turns, and the one with his eyes only glances. `src/ride/storyteller.ts` says what he does when.

`src/ride/told-when-seen.ts` is the one place that decides whether he speaks on the way:

- An entry without `about` says where one is as a hall begins.
- `about: "scene"`, or a place in the hall, belongs to a stop of the wagon (`src/ride/stops.ts` makes one for each, `seenFrom` of a scene says from how far, `src/ride/driving.ts` goes from one to the next, and `src/ride/steering.ts` tells from where somebody looks whether it should). For somebody who only looks ahead, the wagon rolls past without stopping, and it is said on the way. Whoever looks at it has the wagon stand before it.
- An entry about a kind of thing, and everything in `ANYWHERE` in `src/ride/ride.ts`, is a remark: only said to somebody who looks straight at that thing for half a second (`src/ride/looked-at.ts`), not when they rush by, six quiet seconds after the last remark and one after anything else. The wagon then goes so slowly that the thing is still ahead at the last word (`tellsOf` in `src/ride/driving.ts`).
- A remark comes once in a ride, and not again for ten minutes of riding. Nothing waits in a queue. Two entries about the same thing take turns.
- `"lamp"` is for what the wagon waits for. `test/talk.test.ts` lists every other file that may make somebody speak.

## Jokes and notes

- `HIDDEN_GEMS` in `src/story/hidden-gems.ts` are the tags on the shelves, about two in a hall. Each hangs on the very thing it talks about: `src/world/joke-toys.ts` has the shapes and `src/world/joke-things.ts` says how large they are. `src/ride/gems.ts` puts them up.
- What stands between them without a tag is `SHELF_STOCK` in `src/story/shelf-stock.ts`: each ride has its own, and none of it has a joke on the same ride.
- What is written on walls, shelves, boxes and arches is in `src/world/prints.ts`. `only` in `src/world/hall-plan.ts` gives each hall its own. A sign on a shelf stands before the thing it is about: `SOLD` in `src/world/looks.ts`.
- A thing hops when it has been read. A thrown toy bounces off shelves, arches, scenes and ducks, and makes a thing hop or a duck squeak: `Surroundings` in `src/play/physics.ts`.
- Nothing is there twice in the whole game: `test/odd-one.test.ts` and `test/halls.test.ts` look.

## The odd one out

Every ride has one tag in it that doesn't match the rest, with a riddle about it in the exercise book: `ODD_TAGS` in `src/story/hidden-gems.ts` says what is on it and in which hall it is, `src/story/odd-lines.ts` what is said about it, and `src/cabin/odd-drawings.ts` draws it.

## Rooms that break the look

Everything here is warm and cosy, but for two halls that aren't, because that is the joke: a market that goes red, and the next one that goes green. `ROOMS` in `src/ride/rooms/index.ts` says where they are, and there won't be a third. Two figures are in both, and nobody else: one who hides under his bucket and then stands on it in a paper crown, and a gardener who waters his plant. A room sets `hall.paint.wanted` and `src/world/hall-paint.ts` decides how fast the paint comes and goes, so that nothing flashes. Tags and dates keep their colours (`keepsItsColors`), and so do the two figures. Red means up in some countries, so arrows, slopes and people say it, too.

## How it falls down

`src/collapse/cards.ts` lists every ending. All but one are something that could have gone wrong: doing the wrong thing twice brings it all down, a cloth falls over the player's eyes, and a finger pushes a card in its wrapper in under its hem. From there they go back to shortly before, share the card, or start again. Cards and score stay.

To add a card:

1. `src/collapse/cards.ts`: its name in `CardId`, and an entry at the end of `CARDS`. Links hold a card's place in that list, so nothing moves. Clips, count and score follow by themselves.
2. `src/cards/words.ts` and `src/cards/painter/things.ts`: what it and its link say and show ("Links and cards", below). `pnpm draw:cards tin` paints it.
3. `src/collapse/forks.ts`: where it is got, in `FORKS`, or null. A ride that would give the story away also goes into `SPOILS`.
4. Look at `http://localhost:5199/src/collapse/gallery.html?card=tin` while `pnpm dev` runs, in a wide window and in one like a phone. `?link=tin` shows what a friend gets.

To let a ride come down:

1. The first go does something small, and somebody says a line. Both lines go into `TEMPTED` in `src/story/collapse-lines.ts`.
2. The second go: `ride.onFalling?.("cats")` when it starts to come down, so that whoever closes the page now still has the card. Then the joke of the ending itself, three seconds or so. From `begins` on somebody enormous breaks the rest: an entry in `src/collapse/smash/smashes.ts`, which is only data. All of it is over within 11 seconds.
3. `ride.onCollapse?.("cats")` once that has been seen. The cloth, the card, the save and the way back are done from there. The way back is two halls before the hall the ride is in, so the thing has to be there to be done again.

`src/play/temptations/temptation.ts` does all three for a toy that stands beside the line: it is offered to whoever looks straight at it, moves once by itself, the wagon stands for whoever takes hold of it, and it can't be done again before the warning has been heard. A new one is a machine in `src/play/machines` that counts its goes, a class in `src/play/temptations` with what becomes of the ride (`torch` turns the wagon's lamp down when all of it comes close), and a line in `index.ts` there. It gets a hall to itself, two halls or more after the one where the job is, so that going back doesn't mean doing the job again.

`src/ride/brought-down.ts` is where the ride hands over to that somebody, for every card that has an entry. Whatever the machine shows after `begins` comes from `momentAt(since)` and not from adding up: whoever wants no motion is shown four pictures of the same smash. Whatever rides on what came hangs from `partOf("foot").carries`. `http://localhost:5199/src/collapse/gallery.html?smash=cats` plays one with a slider, without the machine.

That somebody is the giant in `src/collapse/smash/the-giant.ts`: one body of 45 metres, like an old broken trunk that walks, with no face and no name. All of it is only seen far off, and nobody makes a part of it larger or smaller. `gallery.html?giant=beside` shows every part next to a hall, and `gallery.html?part=rightHand&pose=hooks` one of them. Behind a broken hall is the wood, `src/world/forest-all-round.ts`.

## Forgotten toys and masks

Toys lie beside the line, on nearly every ride, and never in a hall where a hard day is shown. Each is a nod to something real. Nobody speaks about them, nothing counts them, and the game is whole without them. One press takes one: the wagon stops, it can be turned round, has something on its other side and a card, and is kept. They look out of the toy chest in the room.

- `src/toys/toys.ts` and `masks.ts` have every word, and `isOn: false` takes one out of everything. `where.ts` says where each is. The first screen reads that file to know where a link leads, so no words go into it.
- `src/ride/lying-toys.ts` puts the toys into their halls, and `src/cabin/forgotten-toys.ts` shows those that were found in the toy chest of the room. The hall is claimed: `test/toys.test.ts` says when something else happens there.
- In the jpegs ride the wagon stops before a mirror with masks on hooks (`src/ride/dressing-up.ts`). One press puts one on, "just me" is the first. The board swings away by a press or after a few seconds, and the wagon goes on. It is worn on every ride from then on, by the duck too, and changed at the small mirror in the room.
- `src/toys/play-with.ts` is a toy in the hand, from being taken until it is gone. While `isBusy` or `isHeld` is true, the place leaves its own hands alone.
- `http://localhost:5199/src/toys/toys.html` shows any of them by itself, and the comment in it says how. `src/collapse/gallery.html?card=sock` shows its card.

To add one: its id in `where.ts`, its words, its shape in `src/toys/models` or `masks` and in `toy-model.ts`, its feel in `feel.ts`, then its card and its link, as below.

## Links and cards

Everything that has a link has a picture for it: a crayon sticker on the page of an album, with a title that can be read when it is as wide as a phone. The same sticker, standing, is the front of a card to swap. Both are painted beforehand and are files in `public/cards`; the game only loads them.

- `src/cards/words.ts` has all of what is said: the title on the picture, the one beside it in a chat, the description, and for those who can't see what is shown. A new link is an entry there, and the compiler asks for the rest. PRETEND gets onto whatever could pass for real news by itself.
- `src/cards/painter/things.ts` has what is on each sticker: `draw`, the parts that shine (`foil`) and the corner that has come up (`peel`). `sticker.ts` cuts it out, and `paint.ts` puts it on the page. X lays its own title over the lowest fifth, so nothing that matters is there.
- `src/cards/front.ts` is for whatever shows a card: where its files are, and the front as a file to send.
- `src/cards/card-page.ts` is a card in front of somebody, with its buttons, and the only one there is: endings, toys, masks, shops and links open it through `card-about.ts`, `arrival.ts` or `src/game.ts`. It is a `<dialog>` of the page over the game. `held-card.ts` is the card itself, which leans to the pointer, shines and turns over, `card-clock.ts` says when its wrapper is off, and `back-words.ts` what is on its back. The words of the buttons are in `src/story/card-words.ts`.
- What a browser may refuse is in `src/together/sharing.ts`: without a menu for sharing there are three buttons, and a link that can't be copied or opened is held up to be copied by hand.
- `pnpm draw:cards tin` paints one, and `pnpm show:links tin` shows how X, a chat and LinkedIn would show it. Look at that before you commit. `test/links.test.ts` measures the words and the files.
- `src/together/page-head.ts` writes a page for each into a build. The address of a picture changes with the picture, because chats keep one for weeks.

## The first screen

The page opens on a toy computer that is off. Its power button, any other place on it or any key turns it on: that press lets the browser play sound, starts the music and the loading, and a second or so later there is Envio OS. It is the television on the desk of the room: press START, and once the room has been drawn the view goes back out of the glass into it. Envio OS starts the game, turns the sound off and on and has the settings, and nothing else: no jokes and no story. Those belong to the room and the line, and one is on a sticker on the frame.

- `src/story/desktop-words.ts` has every word on it, `src/desktop/layout.ts` where things are in a window of any shape.
- `src/desktop/pages.ts` says what is on the settings and where each press goes. The first screen lays real buttons over it, and the televisions in the room and on the wagon look up where a press landed (`src/desktop/page-held-up.ts`). A setting more is a field in `src/settings.ts`, a row there, and a line in `applySettings` in `src/services.ts`.
- It is one drawing with real buttons over it (`src/desktop/picture.ts`), and round it the frame of the television (`src/desktop/casing.ts`), whose sizes are those of the real one: `src/world/television-size.ts`. The glass is as high as the real one is as the view sets off, and as wide as the window lets it be. Before it sets off the sides of the frame go to where the real ones are. Nothing may lie in the round corners of the glass: `pnpm test:whole first-screen` measures it.
- The music is `src/engine/theme.ts`, a tune of our own that is worked out in the browser, and it goes on in the room.
- Each block of the button goes to its wagon when one of the `STEPS` has happened, and `src/game.ts` says when with `desktop.reached`. Never let it say anything that hasn't happened.
- This much loads before anybody has asked for the game. Import nothing there that brings three.js or `src/story/script.ts`.
- A link to a card or to today's box shows that card first, over this screen, and its button is the one that starts the game. It is in the page before any script (`withCard` in `src/together/page-head.ts`). Links to a day or a ride open on the same screen, with a thing beside the button and words of their own: `entranceFrom` in `src/together/front-door.ts`.

## The plot

*Everybody says blockchain is probably nothing, so GM-9 and you ride back through its history to see for yourselves, while a too friendly Helpline on the telephone keeps after your twelve secret words.*

- Only GM-9 and the Helpline tell it, in `src/story/script.ts`. A line says first what is seen and what really happened, and has one light joke at most. Whatever needs to be known beforehand to be funny goes on a sign or a tag in the halls, never into somebody's mouth.
- The first minute: GM-9 says why you are here, the telephone rings, the Helpline asks for the words and is told no, and the door opens. `src/story/first-call.ts` waits for each of these.
- Most rides run straight into the next one. The room comes before the rides with a `briefing` in the script, and before the last one: GM-9 says what the ride was, sometimes the telephone rings, and then comes the question on the wooden machine. `briefing` says why it is asked, and `wrong` what was counted by mistake.
- After the head ride the room is dark (`src/story/dark-story.ts`): one thing to do at a time, each said once and lit. It ends with hanging up on the Helpline.
- The last ride warns everybody, and then it is morning. GM-9 asks "So, was it nothing?", and the giant comes.
- One small thread runs beside it: Ines sends her mother envelopes, one a ride, and hears in the morning that all of them came.

## The captions

What is said is written on one card, a sentence or two at a time, in letters of the same size everywhere, with the face and the name of whoever speaks. A part stays for two seconds and half a second for each word, or for as long as its recording takes if that is longer. The last one stays until the next line, or until the player goes on. A press on the card goes to the next part. All of that is in `src/story/talk.ts`. A line without a recording is shown for the same time.

## Things in the room

Whatever can be done between two rides is a thing to touch:

- The wooden machine answers the story's question, and today's.
- The exercise book has a page for each ride, with a ticket for riding it again.
- The blanket has every day, and the telephone book beside the telephone has every contract: nine to pick from, or any address.
- Four things only do something silly (`src/cabin/room-surprises.ts`): a mouse asleep in the top drawer, a yellow button, a small fridge with a penguin in it, and a calendar. They say nothing, nobody needs them, and with less movement they only show how it ends. One more is a class there with a `pose` for every moment, and a place in `src/cabin/cabin.ts`.

## How it is drawn

- Everything inside is a drawing: `engine/cartoon.ts` lights it in steps and `engine/raytrace-shaders.ts` puts ink round it. Only the wood outside is from life, behind its holes: photographs in three layers that slide past each other (`world/daylight-shaders.ts`), and before them real trunks, ferns and ivy (`world/forest-models.ts`). It is soft until somebody looks out, and then the room is (`engine/gaze.ts`).
- The light, the sharp part of the picture and what glows are exactly where the pointer is, never where the game thinks somebody should look. `engine/drawn-distances.ts` knows how far away that is, from the picture itself. `pnpm test:whole looks-light` holds a ray against it all over the picture.
- The sun does the lighting. `world/daylight.ts` lets it in through the holes a hall has (`world/looks.ts` cuts them, and `world/sunbeams.ts` says which halls have to have one that throws a beam across the line), as shafts with dust in them and patches on what they hit, and `world/splash-lights.ts` passes some of that on to the room. Lamps are small and close.
- The player is always indoors, until something enormous takes the roof off. A hall may have holes, never an open roof or a missing wall.

## Worked out, not looked at

`pnpm test:model [part of a file's name]` has whole places in plain code: the real levels, models and handlers, with no browser and no graphics card. A ride with its job is played in about three seconds. A check is `test/model/<name>.check.ts`.

- `openWorld` in `test/model/world.ts` gives a page, a clock that only `step` moves on, `ride("defi")`, and a list of every line that was spoken and every sound that was asked for. One file is one page.
- `play` in `test/model/play.ts` plays a ride as somebody who does what is asked, only looks, hurries on, touches the wrong thing, or presses anywhere. `each` is told after every picture.
- `new Picture(ride.scene, camera)` in `test/model/eye.ts` works out what is seen at each pixel, how much of the picture a thing takes, whether a spot is hidden, and how large every word on a canvas looks and what covers it. It knows no light. What is see-through isn't in it.
- Whatever can be said in numbers is checked here first, over every ride and every moment. A browser is for what only it has: shaders, real pages, real sound.

## Does all of it work together

`pnpm test:whole [part of a file's name]` builds the game, plays it in a browser with a mouse and with a finger, and measures what a player gets to see. It takes minutes, so `pnpm test` leaves it out. What it found is in `.cache/whole/report.md`, in plain words with a picture and a log for each, and in `report.json`.

- A check is a file `test/whole/<name>.check.ts` that calls `check(title, async (game) => ...)`. `game` is `test/whole/driver.ts`: `press`, `drag` and `pressButton` do what a hand does, `until` waits for something in `state()`, `picture` keeps one for `measure` and `difference`, and `found` writes down a fault and goes on. Whoever presses on the middle of something and misses it tries again, as a player does, and that is a fault too, unless it stands beside the line and the wagon rolls. `first-fall.check.ts` is one to copy.
- `pnpm test:whole story-whole-game` plays from START to the good ending in one go, and fails if that takes more than twenty and a half minutes of the game. Its log says how long each ride and each room took.
- `pnpm test:whole story-quick` is the one to run after every change: every link's page and first screen, the settings, the machine for other pages and one short visit with a quest. The other `story-*` files are the whole story, and take hours without a graphics card: every ride from the room to its end and back (`story-rides`), every quest wrong and right (`story-quests`), every ending (`story-endings`), a new player's way (`story-room`), links, and what there is to do on the way. `-t "the ride defi"` or `-t "by touch"` picks some of them.
- `Player` in `test/whole/story.ts` does only what is lit or can be read, and finds it wrong if a place stands still for ten seconds with nothing lit and nobody speaking, if two voices speak at once, or if the card with what is being said is covered, cut off or too small. While the wagon rolls such a silence is only written into the log.
- Always wrong, without asking for it: an error or a warning in the console, a file that isn't there, a request to anybody else, an empty picture, a page that hangs in a loop, something lit that the pointer can't get hold of.
- Never wait for real time. The page has the clock of `test/whole/clock.ts`: nothing moves between two `step`s, what comes by chance is the same each time, and a step ends once every file it asked for is there.
- What is in the scene comes from `test/whole/probe.ts`, which is only in a build made with `--mode whole`. `published.check.ts` looks that it isn't in the other one. It only tells: whatever a check does, it does with the pointer or the keys.
- `looks-*` go through every hall of every ride and measure what somebody would otherwise look for: what floats, stands in the way or is a hole with nothing behind it (`looks-built`), what can't be read (`looks-words`, `looks-ink` for signs in a sunbeam, and `looks-lessons` for the notes that explain something), what a finger can't hit (`looks-buttons`), which scene is behind the wagon where that stands for whoever looks at it (`looks-stops`), what is burnt out, murky or jagged and what a picture costs (`looks-pictures`), whether sunlight falls into enough of what one sees (`looks-sunbeams`), what flashes or flickers (`looks-flashes`, and `looks-flashes-in-endings` for all ten endings up to their cards), what ten rides and ten falls leave behind, by name (`looks-ten-rides`) and what has to come over the line (`looks-loading`). Every limit is in `look-limits.ts`, with where it comes from. So is what is odd on purpose. `WHOLE_RIDES=defi,peg` looks at those rides only, and `WHOLE_HALLS=all` takes a picture of every hall and not of every fourth.
- `story-pauses` rides the first ride, touches every duck on the way, and fails if the robot leaves too little quiet between two pieces of the story, or if one is cut off. `story-told-when-seen` fails if he speaks of something that isn't in the picture. `story-pace` fails if the wagon brakes because he begins to: it goes just so fast that the quiet and the telling fit in before the scene. `story-forget` forgets everything from both televisions, and looks for what is left.
- `story-saves` opens the game with everything a browser may have kept that is no good any more: half a save, one of a newer game, a card that never was.
- `story-fingers` presses beside the middle of things on a phone that draws eight pictures a second. The view turns after a finger, and at sixty pictures a second nobody notices if the game looks too late what is under it.
- An error is told with the line of the source that it came from. When a check misses something that was wrong, put the fault back into a copy, watch the check miss it, and make the check stronger before the fault is mended.
- Every file is played in seven shares, as many side by side as the machine has cores and memory for: `--project share-3` plays only the third. `.github/workflows/play-all.yml` plays all of it on seven machines at once. Start it by hand before a release.
- `.github/workflows/check.yml` runs the types, `pnpm test` and `pnpm test:whole story-quick story-fingers itself published` for every pull request. If that finds something, the report and its pictures are kept with the run as `what-was-found`. It never tries again: the same build gives the same answer.
- What no check can tell is whether it is funny, cute and understood, and whether it all looks like one world. How fast it is, and Safari, need real machines. A person looks at those before a release.
- `WHOLE_BUILD=<folder>` plays a build that is there already, `WHOLE_FOLDER=<folder>` puts everything somewhere else, and `BROWSER=<program>` is another Chromium.

## Record it again

Only after changing something. The results are committed.

| Command | When | Needs |
| --- | --- | --- |
| `pnpm record:levels [chapter...]` | A chapter's blocks or `server/level.ts` changed | A token |
| `pnpm record:indexers [id...]` | A question changed. `dyor` records the listed contracts that have no recording yet | A token and Postgres |
| `pnpm record:pieces [piece...]` | A piece in `shared/pieces.ts` changed. `new-choirs` is only the new look-ups | A token and Postgres |
| `pnpm record:tapes [id...]` | One of the small indexers changed | A token and Postgres |
| `pnpm record:days` | Days have passed since the last time. It only asks for the ones that `.cache/days` hasn't got, slowly: all of them take two hours. `--pack` writes the files again without asking. Keep a copy of `.cache/days`: it isn't in git, and `public/data/days` can only be made again from all of it | A token |
| `pnpm record:dolls` | Never, probably | A token |
| `pnpm record:voices <model> <voices>` | A line changed, or an answer somebody says out loud | Python, ffmpeg and the two files that `scripts/record-voices.py` names |
| `pnpm draw:cards [id...]` | A link, its words or its drawing changed. Paints what links and cards show | Chrome or `BROWSER` |
| `pnpm show:links [id...]` | After that. One sheet of how links look on X, in a chat and on LinkedIn, in `.cache/links.png` | Chrome or `BROWSER` |
| `pnpm fetch:models [name...]` | A model was added | |
| `pnpm bake:light [hall\|hub]` | Something moved in `src/world/bounce-plan.ts` | A few minutes |

## Credits

- Scanned models: [Poly Haven](https://polyhaven.com), all CC0. `scripts/fetch-models.ts` lists every one by name.
- The wood outside, in the distance (`public/assets/daylight`, cut out of these photographs): [river_walk_1](https://polyhaven.com/a/river_walk_1), [misty_pines](https://polyhaven.com/a/misty_pines), [nagoya_wall_path](https://polyhaven.com/a/nagoya_wall_path) and [mossy_forest](https://polyhaven.com/a/mossy_forest) by Greg Zaal, [studio_garden](https://polyhaven.com/a/studio_garden) by Sergej Majboroda, [forest_slope](https://polyhaven.com/a/forest_slope), [lauter_waterfall](https://polyhaven.com/a/lauter_waterfall) and [epping_forest_01](https://polyhaven.com/a/epping_forest_01) by Andreas Mischok, [whipple_creek_regional_park_04](https://polyhaven.com/a/whipple_creek_regional_park_04) by Philip Modin, and [fern_02](https://polyhaven.com/a/fern_02), [grass_medium_01](https://polyhaven.com/a/grass_medium_01), [nettle_plant](https://polyhaven.com/a/nettle_plant) and [celandine_01](https://polyhaven.com/a/celandine_01) by Rob Tuytel and Rico Cilliers. All [CC0](https://polyhaven.com/license).
- The wood outside, close by (`scripts/fetch-forest.ts`): [fern_02](https://polyhaven.com/a/fern_02) and [weed_plant_02](https://polyhaven.com/a/weed_plant_02) by Rob Tuytel and Rico Cilliers, [dead_tree_trunk](https://polyhaven.com/a/dead_tree_trunk) and [bark_brown_02](https://polyhaven.com/a/bark_brown_02) by Rob Tuytel, [rock_moss_set_01](https://polyhaven.com/a/rock_moss_set_01) by Kless Gyzen, [forest_leaves_03](https://polyhaven.com/a/forest_leaves_03) by Rob Tuytel and Dimitrios Savva, all [CC0](https://polyhaven.com/license). [LeafSet024](https://ambientcg.com/view?id=LeafSet024), [LeafSet017](https://ambientcg.com/view?id=LeafSet017), [LeafSet030](https://ambientcg.com/view?id=LeafSet030) and [Foliage001](https://ambientcg.com/view?id=Foliage001) by Lennart Demes, [CC0](https://docs.ambientcg.com/license/).
- Voices: synthetic, spoken by [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). No real person said any of this.
- Fonts: Barlow Condensed, Courier Prime, IBM Plex Mono and Patrick Hand (SIL Open Font License), packaged by [Fontsource](https://fontsource.org).
- 3D: [three.js](https://threejs.org) (MIT), and [cannon-es](https://github.com/pmndrs/cannon-es) (MIT) for what falls over. The models are unpacked by the decoder of [meshoptimizer](https://github.com/zeux/meshoptimizer) (MIT), a copy of which is `src/engine/meshopt-decoder.js`.
- Contract sources: [Sourcify](https://sourcify.dev).
