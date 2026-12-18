# envio/viem

`envio/viem` is viem, with its hot functions ported to Rust. It exports
everything `viem` exports, typed by viem's own `.d.ts`. A function it
overrides returns what viem returns and throws what viem throws: each one
takes a native path for the inputs it handles and envio/viem's own JS port of
viem's code for everything else, never viem's function. `test/noFallback.test.ts`
fails if an envio/viem module calls viem's version of a function it overrides.
The ABI codec and typed-data hash port is `../envio/viem/abi.js`.

```ts
import { decodeEventLog, getAddress, keccak256 } from "envio/viem";
import { mainnet } from "envio/viem/chains";
```

`envio` has no viem dependency: the viem version pinned in
`packages/envio/package.json` (a devDependency) is bundled into
`packages/envio/viem/vendor` by `packages/build-envio/src/vendor-viem.ts`,
with its dependencies (ox, abitype, @noble, @scure, ws), its types and their
licenses. Every Node subpath of viem is `envio/viem/<subpath>`, listed in
`envio`'s exports map; `viem/window` is left out. The bundle is about 2.8 MB
of JS and 10.5 MB of declarations, against about 44 MB in 13,000 files for
viem and its dependencies installed from npm, and `envio/viem` imports in
about 58 ms, addon included, where `viem` takes about 100 ms.

Its native binary comes from the platform package `envio` installs
(`envio-linux-x64`, `envio-darwin-arm64`, ...). A bundler copies the JS and
not that package: keep `envio` external (esbuild's `--external:envio`), or
set `ENVIO_VIEM_ADDON` to the path of the package's `viem.node`. Without
either, importing `envio/viem` throws an error that says so.

The build of the `envio` artifact, `pnpm test`, `pnpm live`, `pnpm upstream` and
`pnpm bench` vendor it first; it is rebuilt when the pin or the script
changes. The speedups per function are in [bench/RESULTS.md](bench/RESULTS.md).

## Layout

| path | what |
| --- | --- |
| `src/` | the `envio-viem` crate: the `viem.node` addon, on raw Node-API; `rpc.rs` is the client, `json_index.rs` indexes its replies |
| `../envio/viem/` | the published JS: `index.js` (overrides), `http.js` (the transport), `format.js` (viem's formatters over indexed replies), `native.js` (loads the addon), `vendor/` (the bundled viem, not in git) |
| `../build-envio/src/vendor-viem.ts` | bundles the pinned viem into `../envio/viem/vendor` |
| `test/` | differential property tests against viem (fast-check), export parity |
| `upstream/` | runs viem's own test suite with the overridden functions taken from envio/viem |
| `scripts/drift.ts` | compares the pinned viem with npm's latest, for the functions envio/viem overrides |
| `viem-sources.lock.json` | hashes of the viem sources each override ports |
| `bench/` | per-function benchmark against viem; `client.mjs`, `clientMemory.mjs` for the client |
| `examples/rpc_server.rs` | the JSON-RPC server `bench/client.mjs` runs against |

## How it is fast

- One native call per JS call, with arguments passed as strings and numbers.
  Building JS values from Rust is the expensive part of Node-API: decoded
  arrays and tuples are built by calling small JS functions (`(...xs) => xs`,
  and generated object-literal builders that give each tuple type one hidden
  class), and digests asked for as bytes are written to one scratch buffer
  that JS copies with `slice`.
- No caches of results: every call does its work, and the work is made
  cheap instead. Where one call has several independent hashes (two
  address topics, the labels of an ENS name, an address array) they run
  together on AVX-512, one Keccak state per 64-bit lane: 2 hashes in 275ns,
  8 in 460ns, against 255ns for one.
- `hashTypedData` sends one program: JS walks the message and writes every
  hash it needs (strings, structs, arrays, address checksums) as a job
  that names its inputs by job index, in one string. The native side puts
  each job at its depth in the struct tree and hashes each depth as one
  batch, so a message costs as many rounds of hashing as it is deep, not as
  many hashes as it holds.
- An ABI, a parameter list or a typed-data `types` object is compiled on its
  first use into flat tables: selectors as a sorted `Uint32Array` of their
  first four bytes (bisection, then one string compare), names as a sorted
  array, and per row an int packing the native plan index above the input
  count. A call makes one lookup, from the object to its tables, as viem's
  API passes the object itself each time. **Define these once and don't
  mutate them after the first call**: a mutated object keeps the tables
  compiled from its first shape.

The floor is the hash itself: keccak costs ~260ns on a 2.3GHz Xeon, and
secp256k1 recovery ~32µs, where viem's pure-JS versions cost ~10µs and
~1.2ms. Functions that are one hash run ~25–30x faster; ones that do more
JS work in viem (namehash, CREATE addresses, typed data, function-data
decoding) run 35–50x. Functions viem already runs in a few hundred
nanoseconds (`formatUnits`, `hexToBigInt`, `encodePacked`) are not
overridden: their cost is reading inputs from memory, which a native call
can't avoid either.

## The client: `createPublicClient` and `http`

viem's own client spends most of a call's CPU in `fetch`: ~300µs across
threads for one unbatched `readContract`, ~185µs of it on the JS thread.
envio/viem's `http` is a port of viem's transport over viem's own RPC client
and batch scheduler (so its retries, dedupe, errors and options are viem's)
and sends the requests from Rust instead: reqwest on a
current-thread tokio runtime, on a thread of its own.

- **What goes native.** A read-only JSON-RPC method (`eth_call`,
  `eth_getLogs`, `eth_getBlockByNumber`, `debug_*`, `trace_*`, ...; the list
  is `readMethods` in `../envio/viem/http.js`) on a transport with no
  `onFetchRequest`, `methods`, `raw` or `fetchOptions` beyond `headers`.
  JSON-RPC batches are built in Rust from the transport's `batch` options;
  JS gets each `result` as JSON text. Other requests go through viem with
  the addon answering its `fetchFn`; writes always do, once. A transport
  given `fetchFn` or `onFetchResponse` is viem's own.
- **Node's network settings.** The addon's client trusts the certificate
  authorities Node's `fetch` trusts (`tls.getCACertificates("default")`:
  Node's bundled ones or the system's with `--use-openssl-ca`, plus
  `NODE_EXTRA_CA_CERTS`) and no proxy. Where `fetch` would connect
  differently, the transport is viem's own: a proxy (`NODE_USE_ENV_PROXY=1`,
  `--use-env-proxy` or an undici global dispatcher), no certificate checks
  (`NODE_TLS_REJECT_UNAUTHORIZED=0`), or a `--tls-*` or `--openssl-config`
  flag. A request the addon cannot connect for (rustls refuses some
  certificates OpenSSL accepts, such as a self-signed one used as its own
  authority) is sent with `fetch`: before a connection nothing was sent.
- **`readContract`.** `createPublicClient` encodes the call in JS, Rust sends
  the `eth_call` (grouped into multicall3 `aggregate3` calls as viem groups
  them, with `batch.multicall`), and the reply is hex-decoded and
  ABI-decoded in Rust with the ABI's compiled plan. A client with an
  `account`, deployless multicall or a chain `transactionRequest` formatter
  is viem's, except Celo's and ZKsync's, which add nothing to a call this
  path takes (recognized by identity, as below). On a client with
  `batch.multicall`, `getBalance` is multicall3's `getEthBalance` through
  this path, batched with the other calls, as viem's is; so is a `call` of
  only `to` and `data` at a block, whose result viem's `call` then reads.
- **Scoped clients.** `client.scope()` gives a client whose requests carry
  the scope's abort signal. Its reads go through viem's request path, which
  the transport still sends from Rust, and decode logs as above.
- **`getBlock`, `getTransaction`, `getTransactionReceipt`, `getLogs`,
  `getFilterChanges`, `getFilterLogs`.** Rust
  indexes the reply (`src/json_index.rs`): where each value sits, in the
  same pass that reads the JSON-RPC envelope, with each object's shape (its
  keys and the kind of each value) numbered once. JS builds viem's objects
  from the reply's bytes, a Node Buffer, copying out each value
  (`latin1Slice`): a value an app keeps holds only its own characters, not
  the reply, as with viem. A value equal to the one before it in a list
  (a block's hash in each of its logs, their event's first topic, often a
  transaction hash) is copied once, and the logs share that string, as they
  share a `BigInt` (`blockNumber`, `blockTimestamp`): on 1,000 real Ethereum
  Transfer logs, 22-29% less main-thread time, and 508 bytes kept per log,
  against 839 before and viem's 811. Short quantities come as
  numbers with the index, and log address topics come checksummed, hashed
  while indexing, for the reads that decode events. One
  generated function builds each shape
  (`../envio/viem/format.js`). Each mirrors viem's `formatBlock`,
  `formatTransaction`, `formatTransactionReceipt` or `formatLog`, or the OP
  Stack formatters that 62 of viem's chains (Base, OP Mainnet...) share,
  ZKsync's, which 20 share, or Celo's: the same keys in the same order, each
  value from the same expression. A shape it doesn't mirror is built by
  viem's formatter; a chain with other formatters for the type (Tempo) uses
  viem's action. Chain formatters are recognized by identity, so the chain must
  come from `envio/viem/chains` (or `envio/viem/op-stack`...), not from an
  installed `viem/chains`.
- **`getBalance`, `getCode`, `getStorageAt`, `getTransactionCount`**, at a
  block number or tag, skip viem's request layer: 7.6µs -> 4.6µs of JS per
  `getBalance`.
- **`getLogs`, `getContractEvents`, `getFilterChanges` and `getFilterLogs`**
  decode through envio/viem's `parseEventLogs`, on any transport.
- **viem's actions built on these.** viem binds its actions to the client
  before envio/viem replaces the reads above, so they are bound again to
  the client with them: `multicall` encodes and decodes each contract's
  call with envio/viem's functions and sends its `aggregate3` through the
  native `readContract` (viem's own `multicall` where the client batches
  multicalls or the call is deployless), `watchContractEvent` and
  `watchEvent` poll through the native `getFilterChanges`, and
  `waitForTransactionReceipt` and `watchBlocks` read through the native
  `getTransactionReceipt` and `getBlock`.
- **Delivery.** Finished requests wait in a queue; the first one spawns a
  task that yields once on the runtime before waking JS, so replies read in
  the same poll arrive in one wake (3.3 per wake with 50 unbatched calls in
  flight). Results of 4 KB or more reach JS as external strings over the
  Rust buffer, their size reported to V8 so GC keeps pace.
- **Failures.** What a native read got and can't answer with (a JSON-RPC
  error, an HTTP status outside 2xx, a reply that isn't JSON-RPC, a timeout,
  a reply over `maxResponseBodySize`, a connection lost after sending) is
  the response to the first attempt of viem's own request, so viem builds
  the error and decides on retries, `retryCount`, `retryDelay` and a 429's
  `Retry-After` included, with no second request. Calls of one failed
  batch share it, so viem batches them again as it would have: in the
  order the addon sent them, which viem's actions reach each after its own
  number of awaits, and with their failures reaching viem's retries in that
  order too. A batch reply with fewer replies than requests fails the
  whole batch, a request that no reply answers gets viem's `Missing
  response for request.`, and a reply with neither `result` nor `error`
  reads as `undefined`, as in viem's batch. A reply viem's action would
  reject is shared the same way: a `readContract` result that doesn't
  decode, or a result its formatter throws on. A call batched through
  multicall3 whose part failed or doesn't decode gets that part when viem
  makes its multicall again. Each request viem makes again is answered by
  its own call's answer, also where viem's batch wait puts requests of
  several answers in one batch, and identical calls are each answered, so
  only viem's retries are sent. The read made again waits out no batch
  wait, which it already did, so the error comes when viem's would; its
  retries are sent natively, batched with the other native requests, as
  viem's own retries are with its requests. The answers are found by request, not by
  async context, so this holds under an app's fake timers too. Only a read
  that couldn't connect is made again by viem.
- **Bodies.** A body reads as Node's fetch reads it, so viem gets the same
  text or error. The addon undoes a `gzip`, `x-gzip`, `deflate` or `br`
  body that decodes whole as one stream (`src/body.rs`); any other coded
  body (cut short, with trailing bytes, more than one coding, a case or
  spacing of its own) reaches JS as it came, and JS undoes it with Node's
  zlib exactly as undici does (`decodedResponse` in http.js): a stream cut
  short gives what it decoded, a broken one fails with `terminated`, an
  unknown coding leaves the body as it is. A connection lost after the
  headers is `terminated` too, and a leading byte order mark is dropped,
  as `TextDecoder` drops it. Header values read as Latin-1 and a status's
  reason phrase as the server sent it, as Node's fetch reads them (header
  bytes past ASCII threw in `new Headers`, uncaught). A reply with `result` or `error` set to
  `null` counts as having it, and only a JSON object is a reply, as in
  viem's `isRpcResponse`.
- **HTTP requests.** Calls go out when, and in the HTTP requests, viem's
  would. The addon keeps each endpoint's batches as viem's schedulers do:
  the JSON-RPC batch, and a multicall batch per multicall3 contract and
  block. A batch that a call would take past its size (a multicall
  batch's `batchSize`, a JSON-RPC batch's count) goes at once, and that
  call starts the next. Each batch's timer is a `setTimeout` with viem's
  `wait`, so the timers fire in viem's order: a multicall batch's then
  queues its aggregate3 call in the JSON-RPC batch, whose timer sends it.
  The transports one `http()` makes share their batches by URL, as viem's
  do: `fallback` makes its transports again for each request, and their
  calls still go out in one batch. An endpoint whose transports are all
  collected is freed, so a client made per read keeps no memory.
- **`ENVIO_VIEM_RPC_THREADS`** (default 1) sets how many runtime threads
  send requests, each with its own connections. Two served 20-35% more
  unbatched calls per second on 4 cores; single calls made together can
  then reach the server out of the order they were made. Batches and
  multicalls stay on one thread, in order.

Where the wire differs from viem's:

- A read that couldn't connect natively (a certificate rustls refuses,
  say) is sent once more, by viem: one extra request.
- A reason phrase with a byte past ASCII (`500 Café`) reads as empty,
  where Node's fetch reads it as UTF-8: hyper's parser keeps no such
  reason. It shows only in an `HttpRequestError` whose body says nothing.
- Native requests take their ids from a counter of their own, which
  viem's requests don't share: an id can repeat across the two.

Calls per second, measured with `bench/client.mjs` against
`examples/rpc_server.rs` (a hyper server with precomputed replies, one
thread) on the same 4-core 2.3GHz Xeon, Node 22, at steady concurrency;
the server's CPU is shared with the client, and runs vary by ±20%:

| call | viem | envio/viem | 2 threads (`ENVIO_VIEM_RPC_THREADS=2`) | JS thread per call, viem / envio/viem |
| --- | --- | --- | --- | --- |
| `readContract`, unbatched | 5,393/s | 41,337/s (7.7x) | 55,136/s (10x) | 185µs / 4.4µs |
| `readContract`, JSON-RPC batch | 73,276/s | 213,025/s (2.9x) | 221,276/s | 13.4µs / 3.2µs |
| `readContract`, multicall3 | 25,210/s | 218,295/s (8.7x) | 206,465/s | 39.7µs / 3.5µs |
| `multicall` action, 100 contracts | 502/s | 3,206/s (6.4x) | | 2.0ms / 0.31ms |
| `getBalance` | 5,268/s | 30,615/s (5.8x) | | 190µs / 4.6µs |
| `getTransaction` | 5,141/s | 33,150/s (6.4x) | 43,000/s | 195µs / 9.5µs |
| `getTransactionReceipt`, 4 logs | 5,379/s | 29,477/s (5.5x) | 31,739/s | 186µs / 15.0µs |
| `getBlock`, 150 transaction hashes | 5,063/s | 22,794/s (4.5x) | 23,921/s | 198µs / 25.5µs |
| `getBlock`, 150 transactions | 935/s | 3,805/s (4.1x) | 3,920/s | 1070µs / 237µs |
| `getLogs`, 1000 logs | 373/s | 1,066/s (2.9x) | | 2.7ms / 0.76ms |
| `getContractEvents`, 1000 logs | 148/s | 623/s (4.2x) | | 6.7ms / 1.50ms |
| `getFilterChanges`, 1000 logs | 140/s | 685/s (4.9x) | | 7.1ms / 1.35ms |

The most calls per second: `batch: true` on the transport or
`batch: { multicall: true }` on the client, which put ~5µs of CPU on each
call. A full block's remaining JS time is what viem's output is made of:
~1000 BigInts and 3000 strings, each string a copy of its characters, so
that a value an app keeps does not keep its reply alive (sharing them saved
~40µs a block, and kept 136 MB for 1000 kept block hashes).

Memory, 4000 `readContract`s in flight (server answers after 300ms):

| | viem | envio/viem |
| --- | --- | --- |
| JS heap per call in flight | 27 KB | 0.7 KB |
| GC time per call | 52µs | 1.5µs |
| process RSS, HTTP | 319 MB | 226 MB |
| process RSS, HTTPS | 582 MB | 247 MB |
| CPU per call, HTTPS, JS thread / all threads | 261 / 386µs | 8.1 / 99µs |

Ideas measured and left out: building `getBlock`'s objects in Rust through
Node-API (150 transactions' objects cost as much as `JSON.parse` plus
viem's formatting), lazy objects (a Proxy or getters: 2-3x slower to
create, and spread or `JSON.stringify` no longer match viem's), and a
multi-thread runtime (86µs CPU per request against 44µs).

## Accounts: `envio/viem/accounts`

`../envio/viem/accounts.js` is viem/accounts with its private key accounts
signing on libsecp256k1, the library behind Bitcoin Core: `sign`,
`signMessage`, `signTypedData`, `signAuthorization`, `signTransaction`,
`privateKeyToAccount`, `privateKeyToAddress`, `hdKeyToAccount` and
`mnemonicToAccount`, and the accounts they make. viem signs with noble's
pure-JS secp256k1; both take the nonce from RFC 6979 and return the low-`s`
signature, so each signature is the one viem makes, byte for byte. About
20µs a signature against viem's 240µs, and 15µs for `privateKeyToAccount`
against 180µs.

A key or hash libsecp256k1 doesn't take (zero or past the curve order, not
32 bytes, not hex) goes to noble, as viem's does, which throws what viem
throws. After `setSignEntropy`, which mixes entropy into each nonce, every
signature is noble's, as viem's is. `mnemonicToAccount` derives the seed with
@scure/bip39, as viem does.

## Commands

From `packages/viem`. The tests build the addon (`cargo build --release`)
unless `ENVIO_VIEM_ADDON` names a built `viem.node`.

```bash
pnpm test                 # differential fuzz and export parity against viem
pnpm live                 # the client against viem on pinned blocks of five chains, through HyperRPC (needs ENVIO_API_TOKEN)
pnpm upstream             # viem's own tests against envio/viem (414)
ENVIO_VIEM_ANVIL=1 pnpm upstream   # and those that fork mainnet through anvil (v1.8.7, viem's pin, on PATH), the replaced client actions' and http transport's included, with viem's test contracts built by forge (779)
pnpm drift:check-lock     # the lock matches the pinned viem's sources
pnpm bench                # writes bench/RESULTS.md (--filter <substring>)
node --expose-gc bench/client.mjs [viem|envio|both] [filter] [--server-threads N]   # calls/s and CPU per call
node --expose-gc bench/clientMemory.mjs run envio readContract 4000
```

## Overriding another function

1. Add the override to `../envio/viem/index.js` (`accounts.js` for
   viem/accounts), keeping viem's name and arity (`test/parity.test.ts` and
   `test/accounts.test.ts` check both). Return viem's result for any input
   the native path doesn't handle. A new subpath also goes in `entries`
   (`upstream/viemSource.ts`), `ownSubpaths`
   (`../build-envio/src/vendor-viem.ts`) and `envio`'s exports map.
2. Add a differential property test in `test/` that compares it with viem on
   generated valid and invalid inputs.
3. Add a bench case in `bench/cases.ts`.
4. `node scripts/drift.ts --update-lock` to record the viem sources it ports.

## Bumping viem

`viem-drift.yml` fails daily while npm's latest viem differs from the pin.
`pnpm drift` prints the source changes in overridden functions. Port them,
bump `viem` in `packages/envio/package.json` and in this package, then run
`pnpm drift --update-lock`, `pnpm test` and `pnpm upstream`. A release that
adds or removes a subpath fails the vendoring with the `./viem/<subpath>`
entries `packages/envio/package.json`'s exports map must list.

`pnpm drift:main` prints the same report for viem's main branch, which no
release has yet: what the next release will likely change in overridden
functions, to plan its port. envio/viem matches the latest release, so
nothing is ported from main.
