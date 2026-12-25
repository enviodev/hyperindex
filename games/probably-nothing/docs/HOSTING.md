# Hosting

The game is a folder of files. Any static host can serve it, under any path. It needs no server, no token and no database: the chain it shows is recorded in `data/`. Two things need a server and are optional: riding together (below), and building an indexer for real, which only `pnpm start` on a player's own computer does.

## Build

```bash
cd games/probably-nothing
pnpm install
VITE_PLAY_URL=https://envio.dev/play-blockchain pnpm build
```

Upload `dist/`. Both variables are read when you build, and neither is a secret.

| Variable | What it does | Without it |
| --- | --- | --- |
| `VITE_PLAY_URL` | The whole address where `dist/` will be. Shared links lead there, the previews of links get the full addresses they need, and the pages find their files whether or not the address ends with a slash. | The build works from any folder. Links lead to the address the game is open at, a link to a card opens without its own preview, and previews may lack the picture. |
| `VITE_RELAY_URL` | The relay for riding together, such as `wss://relay.example.com/together`. | "Ride together" is not on the shelf. Everything else is the same. |

A build with `VITE_PLAY_URL` works only at that path: the pages say `<base href="/play-blockchain/">`. For another path, build again.

## Before it goes public

Some of the toys that lie along the line nod to a person or a company, and a preview shows them before everybody has been asked. Run this first:

```bash
pnpm check:release
```

It lists every toy that still waits for a yes, and exits with 1 while there is one. For each, write who said yes and when into `nod.yes` in `src/toys/toys.ts`, or set its `isOn` to `false`: the game is complete without it. The sock has another story that names no person, for `SOCK_STANDS_IN` in the same file. That one names a shop, so it waits for a yes too.

## Addresses

`dist/` has a page for the front door, `index.html`, and one for every card, such as `tin.html`. A card's page is the same game with a title, a description and a picture of its own, because chats that draw a preview run no scripts. The list comes from `src/collapse/cards.ts`, and the pictures from `public/cards/`. The build says which pictures are missing.

| Address | Answer |
| --- | --- |
| `/play-blockchain` and `/play-blockchain/` | `index.html`, or a redirect from one to the other. Either is fine |
| `/play-blockchain/tin` | `tin.html`, and so on for every card |
| `/play/...` and `/learn-play-blockchain/...` | A permanent redirect to the same place under `/play-blockchain` |
| anything else | The file, or a 404 |

Choose the address before the first link is shared. Links are kept for years, and another host would lose everybody's saved game.

In a Next.js site, with `dist/` copied to `public/play-blockchain/`:

```js
// next.config.mjs
export default {
  async redirects() {
    return [
      { source: "/play/:path*", destination: "/play-blockchain/:path*", permanent: true },
      { source: "/learn-play-blockchain/:path*", destination: "/play-blockchain/:path*", permanent: true },
    ];
  },
  async rewrites() {
    return [
      { source: "/play-blockchain", destination: "/play-blockchain/index.html" },
      { source: "/play-blockchain/:card([a-z-]+)", destination: "/play-blockchain/:card.html" },
    ];
  },
};
```

Elsewhere, look for a setting that serves `tin.html` at `/tin`. In nginx it is `try_files $uri $uri.html $uri/index.html =404;`.

## Its own page, or a frame

Give it a page of its own if you can: it is a first person game and wants the screen. In a frame, use this:

```html
<iframe
  id="probably-nothing"
  title="Probably Nothing, a toy railway game"
  allow="autoplay; fullscreen; clipboard-write; web-share"
  style="width: 100%; aspect-ratio: 16 / 9; border: 0"
></iframe>
<script>
  // A friend's lamp and "?ride=kitties" are in the address of this page, and the game is in the frame.
  document.getElementById("probably-nothing").src = "/play-blockchain/" + location.search + location.hash;
</script>
```

- `VITE_PLAY_URL` is the address of the game, not of the page with the frame. Shared links lead to the game on its own page.
- `autoplay` is for sound, `fullscreen` lets a button of yours fill the screen, the other two are for sharing. Without those two the game shows the link to copy by hand.
- Don't add `sandbox`. If you must, it needs `allow-scripts allow-same-origin allow-popups allow-downloads`.
- On another domain than the page around it, some browsers keep the saved game apart or forget it. Use one domain.
- For a narrow column, link to the page instead. Phones need the whole screen.

## What a visitor downloads

A picture and a button first: about 35 KB of page, code and lettering, and a 125 KB picture. The rest starts after the press: about 500 KB of code, and 340 KB more until the first place is on the screen. Somebody who comes in on a ride, by a link to a card, waits for about 3.5 MB. Each room and ride after that brings its own. The whole folder is about 17 MB without the pictures of the cards, and few visitors ever need all of it. These are the sizes after gzip.

While it loads, a toy wagon moves on with every file that arrives. The front door opens once the first place has been drawn.

Once, after the press, it asks for `api/status` to see whether it runs on a player's own computer. A 404 there is the right answer from a static host.

## Headers

| Path | Cache-Control |
| --- | --- |
| `index.html`, `tin.html` and the other pages | `no-cache` |
| `assets/*` | `public, max-age=31536000, immutable` (the names change with the content) |
| the rest | `public, max-age=3600` (the names stay) |

Compress HTML, JavaScript, CSS, JSON and `.glb` with gzip or Brotli.

A content security policy that the game was tested with. Put your relay in `connect-src`, and in `frame-ancestors` the sites that may frame it:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data: wss://relay.example.com; worker-src 'self' blob:; base-uri 'self'; form-action 'none'; frame-ancestors 'self'
```

`base-uri 'self'` is for the `<base>` of a build with `VITE_PLAY_URL`: with `'none'` the pages of the cards find nothing. `wasm-unsafe-eval` and `blob:` are for unpacking the models and textures. Cross-origin isolation (COOP and COEP) is not needed. `X-Frame-Options: DENY` or `SAMEORIGIN` elsewhere on the site also stops frames from other sites here.

## Links worth posting

- `/play-blockchain` is the front door.
- `/play-blockchain/tin` and the other cards say what fell down, and take a friend to where it happened: beside the thing in the room, or on a ride eight halls before it. Those that would give the story away open the front door. After `#card=` such a link holds the sender's lamp and score.
- `/play-blockchain?ride=kitties` starts shortly before the best moment of one ride, for somebody with 90 seconds. The rides: `genesis`, `dao`, `kitties`, `defi`, `jpegs`, `peg`, `merge`, `halt`, `weekend`, `letters`. The last two chapters would give the story away and open only for people who have been there. Such a ride doesn't count as progress.
- `/play-blockchain#lamp=...` is a lamp from a friend. The part after `#` is never sent to your server. It holds a colour, a name from a list, a keepsake and a ride, and nothing else: whatever somebody writes there, the page shows only words that are in the game.

## Riding together

Up to eight people with the same link see each other's lamps on the line. A small relay passes that on. It stores nothing, logs nobody, and knows no names, only numbers for a list. If it is down, everybody rides alone and no error appears.

With `pnpm start` it is already there, at `/together` on the same port. That server listens on this computer only. For the public one:

```bash
TOGETHER_ORIGINS=https://envio.dev HOST=0.0.0.0 PORT=2141 node server/together.ts
```

- It needs Node.js 22.18 or later, `server/together.ts` with the `src/together` and `src/collapse` folders next to it as in this repository, and nothing installed.
- `TOGETHER_ORIGINS` lists the sites that may join, separated by commas. Without it only pages on the relay's own address may.
- Put something in front that speaks `wss://` and passes on upgrades (Caddy, nginx, a platform's load balancer), with idle timeouts over a minute.
- Run one process. Friends who land on two processes don't meet, so don't scale it out.
- It is happy on the smallest machine there is. `GET /` answers `ok`, for a health check.
- It has room for 2,000 people at once, eight to a party, 256 bytes to a message and 20 messages a second from each. It has no limit per address, because it never looks at addresses. Set one in the proxy if somebody is a nuisance.
- A static host or a function that ends after each request can't run it.

A restart costs nobody anything: the lamps go out for a few seconds and come back.

## Counting

The game counts nothing and sends nothing. If you want to know whether it works, `measure` in `src/together/measure.ts` is the one place to do it. It is called when somebody:

- comes in, and through what: the front door, a friend's lamp, a party, or a link to one ride or card;
- finishes a ride, and which;
- lights a lamp for a friend;
- keeps or sends a postcard;
- takes a crate home;
- gets a card, and which;
- shows a card to somebody, and which.

Those seven say who arrives because of a friend, where people stop, and whether anybody goes from playing to using. Count totals, without ids or cookies, and add the address you send to to `connect-src`. The front door says "no sign-in" and "no coins"; keep that true.
