# Hosting

The game is a folder of files. Any static host can serve it, under any path. It needs no server, no token and no database: the chain it shows is recorded in `data/`. Only building an indexer for real needs a server, and that is `pnpm start` on a player's own computer.

## Build

```bash
git clone https://github.com/enviodev/probably-nothing
cd probably-nothing
pnpm install
VITE_STATIC=1 VITE_PLAY_URL=https://envio.dev/probably-nothing pnpm build
```

Upload `dist/`, with `licenses.txt` in it: it holds the notices that the libraries and fonts ask for. The variables are read when you build, and are no secrets.

| Variable | What it does | Without it |
| --- | --- | --- |
| `VITE_PLAY_URL` | The whole address where `dist/` will be. Shared links lead there, the previews of links get the full addresses they need, and the pages find their files whether or not the address ends with a slash. | The build works from any folder. Links lead to the address the game is open at, a link to a card opens without its own preview, and previews lack the picture, because chats want its whole address. |
| `VITE_STATIC` | The game knows that it has no server, and doesn't ask for one. Leave it out of a build for `pnpm start`, or that builds no indexers for real. | It asks for `api/status` once, after START, and plays on when the answer is a 404. A host that doesn't answer holds it up for at most 2.5 seconds. |

A build with `VITE_PLAY_URL` works only at that path: the pages say `<base href="/probably-nothing/">`. For another path, build again. `pnpm start` serves such a build at its path, too, so you can look at it: http://localhost:2140/probably-nothing/.

The build stops when a picture of a card or a voice is missing from `public/`.

## Before it goes public

The toys along the line and the masks nod to companies and people. Every one is our own drawing, never a logo, and every card says who made it. Run this first:

```bash
pnpm check:release
```

It lists every website that a card links to and every account that a ready-made post on X names, with what of theirs is never copied. Press each link once. Those of companies are all in `src/toys/official.ts`. If a company would rather not be named in posts, set `isTagged` to `false` on its toy the same day; the link on the card stays.

## Addresses

`dist/` has a page for the front door, `index.html`, and one for everything that has a link, such as `tin.html`, `sock.html` or `today.html`. Such a page is the same game with a title, a description and a picture of its own, because chats that draw a preview run no scripts. The list and its words are `src/cards/words.ts`, and the pictures are in `public/cards/`. A build stops if one is missing.

| Address | Answer |
| --- | --- |
| `/probably-nothing` and `/probably-nothing/` | `index.html`, or a redirect from one to the other. Either is fine |
| `/probably-nothing/tin` | `tin.html`, and so on for every ending, toy, mask and shop, and `today` |
| `/probably-nothing/machine` | `machine.html`, the wooden machine alone (below) |
| `/play/...` and `/play-blockchain/...` | A permanent redirect to the same place under `/probably-nothing` |
| anything else | The file, or a 404 |

Choose the address before the first link is shared. Links are kept for years, and another host would lose everybody's saved game.

In a Next.js site, with `dist/` copied to `public/probably-nothing/`:

```js
// next.config.mjs
export default {
  async redirects() {
    return [
      { source: "/play/:path*", destination: "/probably-nothing/:path*", permanent: true },
      { source: "/play-blockchain/:path*", destination: "/probably-nothing/:path*", permanent: true },
    ];
  },
  async rewrites() {
    return [
      { source: "/probably-nothing", destination: "/probably-nothing/index.html" },
      { source: "/probably-nothing/:card([a-z-]+)", destination: "/probably-nothing/:card.html" },
    ];
  },
};
```

Elsewhere, look for a setting that serves `tin.html` at `/tin`. In nginx it is `try_files $uri $uri.html $uri/index.html =404;`.

## How a link looks elsewhere

`pnpm show:links` draws every link as X, a chat and LinkedIn would, without asking them. After the upload, try the real ones by hand, and with one link that hasn't been posted yet, because they remember:

- X: write a post with the link on a computer and on a phone. It needs no approval, and its old card validator shows no preview any more.
- Discord: the Embed Debugger on its developer site. LinkedIn: the Post Inspector, which also makes it forget the old picture.
- WhatsApp and Messages: send it to yourself.

Each picture is a JPEG of 1200 by 630 and under 300 KB. Its address ends with `?v=` and a part of what is in the file, so a new picture is a new address and nobody is shown the old one. Leave the query alone if you put a cache in front. The pages have to answer a program that runs no scripts and has no cookies: a wall against bots in front of them takes the pictures away.

## Its own page, or a frame

Give it a page of its own if you can: it is a first person game and wants the screen. In a frame, use this:

```html
<iframe
  id="probably-nothing"
  title="Probably Nothing, a toy train game"
  allow="autoplay; fullscreen; clipboard-write; web-share"
  style="width: 100%; aspect-ratio: 16 / 9; border: 0"
></iframe>
<script>
  // "?ride=kitties" is in the address of this page, and the game is in the frame.
  document.getElementById("probably-nothing").src = "/probably-nothing/" + location.search + location.hash;
</script>
```

- `VITE_PLAY_URL` is the address of the game, not of the page with the frame. Shared links lead to the game on its own page.
- `autoplay` is for sound, `fullscreen` lets a button of yours fill the screen, the other two are for sharing. Without those two the game copies the link another way, or holds it up to be copied by hand.
- Don't add `sandbox`. If you must, it needs `allow-scripts allow-same-origin allow-popups allow-downloads`.
- On another domain than the page around it, some browsers keep the saved game apart or forget it. Use one domain.
- For a narrow column, link to the page instead. Phones need the whole screen.

## The machine alone

`machine.html`, at `/probably-nothing/machine`, is one question on the wooden indexer, for a page about something else. It takes about a minute, and ends with one way in: to the game, in the whole window.

```html
<iframe
  title="How many kittens were born? Ask a wooden machine."
  src="/probably-nothing/machine"
  loading="lazy"
  style="width: 100%; height: min(500px, 80vh); border: 0"
></iframe>
```

- Any shape works. On a phone give it more height than width, such as `height: 80vh`.
- It makes no sound before a press or a key, stands still while it is out of sight, and leaves the wheel, the Tab key and a finger that scrolls to your page.
- It downloads about 340 KB, after gzip, and 8 KB of sounds with the first press. Nothing is asked of a server.
- With `sandbox`, it needs `allow-scripts allow-same-origin allow-top-navigation-by-user-activation`.

## What a visitor downloads

A toy computer that is off first: about 50 KB of page, code and lettering, and no pictures, for it is drawn on the spot. Whoever comes by the link to a card gets that card as well: about 350 KB, in the page before any script. The rest starts once somebody turns the computer on, or presses the button of that card: about 765 KB of code, and about 1.1 MB of room until that is on the screen. Voices and sound, another 1.7 MB, come beside it and hold nothing up. Somebody who comes in on a ride, by a link to a card, waits for about 4 MB. Each room and ride after that brings its own. The whole folder is about 19 MB and another 20 MB of pictures for cards and links, and few visitors ever need all of it. These are the sizes after gzip.

While it loads, a block of the button goes onto a toy train for each thing that has really happened: the code is here, the lettering, the room, its paint, the first pictures. Then the view goes back out of that computer into the room it stands in. A ride has no such computer, so there the first screen fades.

Built without `VITE_STATIC`, it asks for `api/status` once, after START, to see whether it runs on a player's own computer. A 404 there is the right answer from a static host.

## Headers

| Path | Cache-Control |
| --- | --- |
| `index.html`, `tin.html` and the other pages | `no-cache` |
| `assets/*` | `public, max-age=31536000, immutable` (the names change with the content) |
| the rest | `public, max-age=3600` (the names stay) |

Keep the files of the last few builds in `assets/` for some days when you upload a new one. Whoever has the game open still asks for the old names.

Compress HTML, JavaScript, CSS, JSON, `.glb` and `.bin` with gzip or Brotli.

A content security policy. `pnpm start` sends the same one, and `pnpm test:whole` plays under it. Put in `frame-ancestors` the sites that may frame it:

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data:; worker-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'
```

`base-uri 'self'` is for the `<base>` of a build with `VITE_PLAY_URL`: with `'none'` the pages of the cards find nothing. `blob:` is for the pictures inside the models and for the cards that can be saved. Nothing in the game is WebAssembly or a worker. Cross-origin isolation (COOP and COEP) is not needed. `X-Frame-Options: DENY` or `SAMEORIGIN` elsewhere on the site also stops frames from other sites here.

## Links worth posting

- `/probably-nothing` is the front door.
- `/probably-nothing/tin` and the other cards say what fell down, and take a friend to where it happened: beside the thing in the room, or on a ride four halls before it. Those that would give the story away open the front door.
- `/probably-nothing/sock` and the other toys and masks have a picture of their own, and start two halls before it. Those of the room, and those that would give the story away, open the front door.
- `/probably-nothing/sushi` and the other shop windows of the street have a picture, too, and open the front door.
- `/probably-nothing?ride=kitties` is one ride from its start, for somebody with a minute. The rides: `genesis`, `dao`, `kitties`, `defi`, `jpegs`, `peg`, `merge`, `halt`, `weekend`, `letters`. The last two chapters would give the story away and open only for people who have been there. Such a ride doesn't count as progress.

## Counting

The game counts nothing and sends nothing. If you want to know whether it works, `measure` in `src/together/measure.ts` is the one place to do it. It is called when somebody:

- comes in, and through what: the front door, today's box, or a link to one ride, day or card;
- finishes a ride, and which;
- keeps or sends a postcard, or how today's box went;
- takes a crate home;
- gets a card, and which;
- shows a card to somebody, and which.

Those say who arrives because of a friend, where people stop, and whether anybody goes from playing to using. Count totals, without ids or cookies, and add the address you send to to `connect-src`. The front door says "no sign-in" and "no coins"; keep that true.
