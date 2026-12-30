# Benchmarks

Runs small indexers end to end with `envio start`, on two builds of the `envio` package in turn, and compares them. CI does this for every pull request, against the build of `main` that it started from. The table is in the summary of the run.

It fails when, in any case,

- a table holds other rows in one run than in another,
- an indexer doesn't finish, or doesn't handle every event,
- handlers run, or storage is asked for rows, over 10% more often per event. On a quiet machine, two runs of the same code differ by up to 2% in what they ask of storage, and by up to 9% in handler runs.

Time, CPU and memory are only reported, because two runs of the same code easily differ by 10%, and by more on CI's machines. Look at them all the same.

If more work is the price of something better, say so in the pull request, add the label `benchmark-change-accepted` and run the job again. Other rows always fail.

## Run it

It needs Linux, `psql` and Postgres, on port 5433 unless `ENVIO_PG_PORT` and the like say otherwise. Each build is a directory with `envio` and `envio-linux-x64` in it, as CI has them. To build your checkout, run this in the root of the repository:

```sh
cargo build --profile ci --lib
node packages/build-envio/src/build-artifact.ts --version 0.0.1-dev --out /tmp/mine/envio
mkdir -p /tmp/mine/envio-linux-x64 && cp target/ci/libenvio.so /tmp/mine/envio-linux-x64/envio.node
(cd /tmp/mine/envio && pnpm install --prod --no-optional --ignore-workspace)
```

Do the same in a checkout of `main`, or download its build:

```sh
gh run download RUN_ID --name npm-pkg-envio --dir /tmp/main/envio
gh run download RUN_ID --name npm-pkg-envio-linux-x64 --dir /tmp/main/envio-linux-x64
(cd /tmp/main/envio && pnpm install --prod --no-optional --ignore-workspace)
```

Then, here:

```sh
pnpm fetch-recorded-logs   # once, with ENVIO_API_TOKEN
pnpm compare --baseline /tmp/main --candidate /tmp/mine
pnpm compare --baseline /tmp/main --candidate /tmp/mine --cases factory,erc20 --rounds 5
```

## Cases

`src/cases.ts` lists them, and says what each one guards. `cases/NAME` is an ordinary project. The two real ones index recorded logs of Ethereum, which `pnpm fetch-recorded-logs` gets from HyperSync. All others index a chain that `src/chain.ts` generates. A process of its own serves either as an RPC provider.

A case that resumes on stored rows starts on a database that has a row for every address, 2 ms away in each direction. So it shows what loading from storage costs.
