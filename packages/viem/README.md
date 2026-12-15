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
| `src/` | the `envio-viem` crate: the `viem.node` addon, on raw Node-API |
| `../envio/viem/` | the published JS: `index.js` (overrides), `native.js` (loads the addon) |
| `test/` | differential property tests against viem (fast-check), export parity |
| `upstream/` | runs viem's own test suite with the overridden functions taken from envio/viem |
| `scripts/drift.ts` | compares the pinned viem with npm's latest, for the functions envio/viem overrides |
| `viem-sources.lock.json` | hashes of the viem sources each override ports |
| `bench/` | per-function benchmark against viem |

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

## Commands

From `packages/viem`. The tests build the addon (`cargo build --release`)
unless `ENVIO_VIEM_ADDON` names a built `viem.node`.

```bash
pnpm test                 # differential fuzz and export parity against viem
pnpm upstream             # viem's own tests against envio/viem
pnpm drift:check-lock     # the lock matches the pinned viem's sources
pnpm bench                # writes bench/RESULTS.md (--filter <substring>)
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
