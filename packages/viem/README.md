# envio/viem

`envio/viem` is viem, with its hot functions ported to Rust. It exports
everything `viem` exports, typed by viem's own `.d.ts`. A function it
overrides returns what viem returns and throws what viem throws: each one
takes a native path for the inputs it handles and calls viem's own function
for everything else.

```ts
import { decodeEventLog, getAddress, keccak256 } from "envio/viem";
```

The viem version is pinned in `packages/envio/package.json`. The speedups per
function are in [bench/RESULTS.md](bench/RESULTS.md).

## Layout

| path | what |
| --- | --- |
| `src/` | the `envio-viem` crate: the `viem.node` addon, on raw Node-API; `rpc.rs` is the client |
| `../envio/viem/` | the published JS: `index.js` (overrides), `http.js` (the transport), `native.js` (loads the addon) |
| `test/` | differential property tests against viem (fast-check), export parity |
| `upstream/` | runs viem's own test suite with the overridden functions taken from envio/viem |
| `scripts/drift.ts` | compares the pinned viem with npm's latest, for the functions envio/viem overrides |
| `viem-sources.lock.json` | hashes of the viem sources each override ports |
| `bench/` | per-function benchmark against viem; `client.mjs`, `clientMemory.mjs` for the client |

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

viem's own client spends most of a call's CPU in `fetch`: ~280µs across
threads for one unbatched `readContract`, ~150µs of it on the JS thread.
envio/viem's `http` keeps viem's transport (its retries, dedupe, errors and
options) and sends the requests from Rust instead: reqwest on one
current-thread tokio runtime, on a thread of its own.

- **What goes native.** A read-only JSON-RPC method (`eth_call`,
  `eth_getLogs`, `eth_getBlockByNumber`, `debug_*`, `trace_*`, ...; the list
  is `readMethods` in `../envio/viem/http.js`) on a transport with no
  `onFetchRequest`, `methods`, `raw` or `fetchOptions` beyond `headers`.
  JSON-RPC batches are built in Rust from the transport's `batch` options;
  JS gets each `result` as JSON text. Other requests, and every request of
  a transport given `fetchFn` or `onFetchResponse`, go through viem with
  the addon answering its `fetchFn`. Writes always go through viem, once.
- **`readContract`.** `createPublicClient` encodes the call in JS, Rust sends
  the `eth_call` (grouped into multicall3 `aggregate3` calls as viem groups
  them, with `batch.multicall`), and the reply is hex-decoded and
  ABI-decoded in Rust with the ABI's compiled plan. A client with an
  `account`, a chain `transactionRequest` formatter or deployless multicall
  is viem's.
- **`getLogs` and `getContractEvents`** are viem's, decoding through
  envio/viem's `parseEventLogs`, on any transport.
- **Delivery.** Finished requests wait in a queue; the first one spawns a
  task that yields once on the runtime before waking JS, so replies read in
  the same poll arrive in one wake (3.3 per wake with 50 unbatched calls in
  flight). Results of 4 KB or more reach JS as external strings over the
  Rust buffer, their size reported to V8 so GC keeps pace.
- **Failures.** A JSON-RPC error is viem's `RpcRequestError`, with no second
  request. Any other failure of a native read (HTTP status, non-JSON reply,
  network error, timeout, a reply over `maxResponseBodySize`, a call that
  can't be decoded) is made again by viem, which then retries and throws as
  it does.

Where the wire differs from viem's:

- A read that fails natively for a reason other than a JSON-RPC error is
  sent once more, by viem: one extra request, and a timeout waits twice.
- With both `batch.multicall` and a JSON-RPC `batch`, the same calls can be
  grouped into fewer HTTP requests.
- `readContract`'s native path doesn't dedupe identical concurrent calls.
- Over HTTPS, reqwest negotiates HTTP/2 and multiplexes every call in flight
  over one connection, where Node's fetch opens one HTTP/1.1 connection per
  concurrent request.

Measured with `bench/client.mjs` (CPU) and `bench/clientMemory.mjs`
(memory) against a local server in a child process, Node 22, 2.3GHz Xeon:

| call | viem JS thread | envio/viem JS thread | viem all threads | envio/viem all threads |
| --- | --- | --- | --- | --- |
| `readContract`, unbatched | 173µs | 7.9µs (22x) | 282µs | 46µs (6.2x) |
| `readContract`, JSON-RPC batch | 27µs | 3.7µs (7.4x) | 37µs | 10µs (3.6x) |
| `readContract`, multicall3 | 23µs | 2.9µs (7.8x) | 37µs | 7.6µs (4.9x) |
| `getTransaction` | 143µs | 16.5µs (8.6x) | 219µs | 50µs (4.4x) |
| `getBlock`, 150 transactions | 865µs | 426µs (2.0x) | 1204µs | 808µs (1.5x) |
| `getContractEvents`, 1000 logs | 6.1ms | 2.9ms (2.1x) | 8.0ms | 4.9ms (1.6x) |

Throughput against the same server, the JS thread no longer the limit:
multicall 43k to 89k calls/s, unbatched `readContract` 5.7k to 24k/s.
`getBlock` and `getLogs` remain viem's formatting in JS (and
`JSON.parse`): their gain is the fetch and, for logs, the decoding.

Memory, 4000 `readContract`s in flight (server answers after 300ms):

| | viem | envio/viem |
| --- | --- | --- |
| JS heap per call in flight | 27 KB | 0.7 KB |
| GC time per call | 52µs | 1.5µs |
| process RSS, HTTP | 319 MB | 226 MB |
| process RSS, HTTPS (HTTP/2 for envio/viem) | 563 MB | 170 MB |
| CPU per call, HTTPS, JS thread / all threads | 250 / 375µs | 10.5 / 49µs |

Ideas measured and left out: building `getBlock`'s objects in Rust
(creating 150 transactions' objects through Node-API costs as much as
`JSON.parse` plus viem's formatting, ~180µs of it checksumming addresses),
and a multi-thread runtime (86µs CPU per request against 44µs).

## Commands

From `packages/viem`. The tests build the addon (`cargo build --release`)
unless `ENVIO_VIEM_ADDON` names a built `viem.node`.

```bash
pnpm test                 # differential fuzz and export parity against viem
pnpm upstream             # viem's own tests against envio/viem
pnpm drift:check-lock     # the lock matches the pinned viem's sources
pnpm bench                # writes bench/RESULTS.md (--filter <substring>)
node --expose-gc bench/client.mjs           # the client's CPU per call, viem and envio/viem
node --expose-gc bench/clientMemory.mjs run envio readContract 4000
```

## Overriding another function

1. Add the override to `../envio/viem/index.js`, keeping viem's name and
   arity (`test/parity.test.ts` checks both). Return viem's result for any
   input the native path doesn't handle.
2. Add a differential property test in `test/` that compares it with viem on
   generated valid and invalid inputs.
3. Add a bench case in `bench/cases.ts`.
4. `node scripts/drift.ts --update-lock` to record the viem sources it ports.

## Bumping viem

`viem-drift.yml` fails daily while npm's latest viem differs from the pin.
`pnpm drift` prints the source changes in overridden functions. Port them,
bump `viem` in `packages/envio/package.json` and in this package, then run
`pnpm drift --update-lock`, `pnpm test` and `pnpm upstream`.
