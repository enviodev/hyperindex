# Hosting

The game is a folder of files. Any static host can serve it, under any path. It needs no server, no token and no database: the chain it shows is recorded in `data/`. Two things need a server and are optional: riding together (below), and building an indexer for real, which only `pnpm start` on a player's own computer does.

## Build

```bash
cd games/probably-nothing
pnpm install
VITE_PLAY_URL=https://envio.dev/play/ pnpm build
```

Upload `dist/`. Both variables are read when you build, and neither is a secret.

| Variable | What it does | Without it |
| --- | --- | --- |
| `VITE_PLAY_URL` | The address people see and share. Links in lamps and postcards lead there, and the picture for link previews gets the full address that most sites need. | Links lead to the address the game is open at. Fine without a frame. Previews may lack the picture. |
| `VITE_RELAY_URL` | The relay for riding together, such as `wss://relay.example.com/together`. | "Ride together" is not on the shelf. Everything else is the same. |

The path must end with a slash: redirect `/play` to `/play/`, or the page looks for its files one folder up.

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
  document.getElementById("probably-nothing").src = "/play/" + location.search + location.hash;
</script>
```

- Set `VITE_PLAY_URL` to the page with the frame, or shared links lead to the game alone.
- `autoplay` is for sound, `fullscreen` lets a button of yours fill the screen, the other two are for sharing. Without those two the game shows the link to copy by hand.
- Don't add `sandbox`. If you must, it needs `allow-scripts allow-same-origin allow-popups allow-downloads`.
- On another domain than the page around it, some browsers keep the saved game apart or forget it. Use one domain.
- For a narrow column, link to the page instead. Phones need the whole screen.

## What a visitor downloads

A picture and a button first: about 35 KB of page and code, and a 125 KB picture. The rest starts after the press: about 390 KB of code, then the room, then each ride as it is needed. The whole folder is about 37 MB, and few visitors ever need all of it.

Once, after the press, it asks for `api/status` to see whether it runs on a player's own computer. A 404 there is the right answer from a static host.

## Headers

| Path | Cache-Control |
| --- | --- |
| `index.html` | `no-cache` |
| `assets/*` | `public, max-age=31536000, immutable` (the names change with the content) |
| the rest | `public, max-age=3600` (the names stay) |

Compress HTML, JavaScript, CSS, JSON and `.glb` with gzip or Brotli.

A content security policy that the game was tested with. Put your relay in `connect-src`, and in `frame-ancestors` the sites that may frame it:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data: wss://relay.example.com; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'
```

`wasm-unsafe-eval` and `blob:` are for unpacking the models and textures. Cross-origin isolation (COOP and COEP) is not needed. `X-Frame-Options: DENY` or `SAMEORIGIN` elsewhere on the site also stops frames from other sites here.

## Links worth posting

- `/play/` is the front door.
- `/play/?ride=kitties` starts shortly before the best moment of one ride, for somebody with 90 seconds. The rides: `genesis`, `dao`, `kitties`, `defi`, `jpegs`, `peg`, `merge`, `halt`, `weekend`, `letters`. The last two chapters would give the story away and open only for people who have been there. Such a ride doesn't count as progress.
- `/play/#lamp=...` is a lamp from a friend. The part after `#` is never sent to your server. It holds a colour, a name from a list, a keepsake and a ride, and nothing else: whatever somebody writes there, the page shows only words that are in the game.

## Riding together

Up to eight people with the same link see each other's lamps on the line. A small relay passes that on. It stores nothing, logs nobody, and knows no names, only numbers for a list. If it is down, everybody rides alone and no error appears.

With `pnpm start` it is already there, at `/together` on the same port. That server listens on this computer only. For the public one:

```bash
TOGETHER_ORIGINS=https://envio.dev HOST=0.0.0.0 PORT=2141 node server/together.ts
```

- It needs Node.js 22.18 or later, `server/together.ts` with the `src/together` folder next to it as in this repository, and nothing installed.
- `TOGETHER_ORIGINS` lists the sites that may join, separated by commas. Without it only pages on the relay's own address may.
- Put something in front that speaks `wss://` and passes on upgrades (Caddy, nginx, a platform's load balancer), with idle timeouts over a minute.
- Run one process. Friends who land on two processes don't meet, so don't scale it out.
- It is happy on the smallest machine there is. `GET /` answers `ok`, for a health check.
- It has room for 2,000 people at once, eight to a party, 256 bytes to a message and 20 messages a second from each. It has no limit per address, because it never looks at addresses. Set one in the proxy if somebody is a nuisance.
- A static host or a function that ends after each request can't run it.

A restart costs nobody anything: the lamps go out for a few seconds and come back.

## Counting

The game counts nothing and sends nothing. If you want to know whether it works, `measure` in `src/together/measure.ts` is the one place to do it. It is called when somebody:

- comes in, and through what: the front door, a friend's lamp, a party or a link to one ride;
- finishes a ride, and which;
- lights a lamp for a friend;
- keeps or sends a postcard;
- takes a crate home.

Those five say who arrives because of a friend, where people stop, and whether anybody goes from playing to using. Count totals, without ids or cookies, and add the address you send to to `connect-src`. The front door says "no sign-in" and "no coins"; keep that true.
