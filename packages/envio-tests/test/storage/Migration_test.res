open Vitest

// What a restart does with a config.yaml or schema edited since the database
// was built. The changes applied in place are a chain added under
// `envio start --chain`, and those to a chain `envio start --chain --restart`
// starts over; every other change to what the database holds is refused and
// needs a resync. What config.yaml owns but the database doesn't
// (sources, block lag, a contract's start block) is read on every start. A
// migration the indexer learns to apply flips its case here from `Refused`.

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let address = n => `0x000000000000000000000000000000000000000${n->Int.toString}`

let chain = (
  id,
  ~startBlock="1",
  ~endBlock=?,
  ~maxReorgDepth=?,
  ~blockLag=?,
  ~rpc="https://rpc.example.test",
  ~contract="Token",
  ~addresses=[address(1)],
  ~contractStartBlock=?,
) => {
  let optional = (key, value) =>
    value->Option.mapOr("", value => `\n    ${key}: ${value->Int.toString}`)
  `
  - id: ${id->Int.toString}
    rpc:
      url: ${rpc}
      for: sync
    start_block: ${startBlock}${optional("end_block", endBlock)}${optional(
      "max_reorg_depth",
      maxReorgDepth,
    )}${optional("block_lag", blockLag)}
    contracts:
      - name: ${contract}
        address: [${addresses
    ->Array.map(address => `"${address}"`)
    ->Array.join(", ")}]${contractStartBlock->Option.mapOr("", startBlock =>
      `\n        start_block: ${startBlock->Int.toString}`
    )}
`
}

let deployment = (
  ~name="migration",
  ~chains,
  ~contracts=["Token"],
  ~schema=schema,
  ~addressFormat="checksum",
  ~storage="",
  // An `envio dev` run's, so a refusal names the command a developer reruns.
  ~overrides: Core.Testing.overrides={dev: true},
) =>
  Scenario.make(
    ~schema,
    ~overrides,
    ~unsupported=storage === "" ? [] : Scenario.configuresOwnStorage,
    ~configYaml=`
name: ${name}
disable_default_cross_chain: true
address_format: ${addressFormat}
contracts:${contracts
      ->Array.map(contract =>
        `
  - name: ${contract}
    events:
      - event: Transfer()`
      )
      ->Array.join("")}
chains:${chains->Array.join("")}${storage}`,
  )

let deployed = deployment(~chains=[chain(1)])

let postgresAlone = `
storage:
  postgres:
    default: true
`
let clickHouseBesidePostgres = `
storage:
  postgres:
    default: true
  clickhouse: true
`
let paired = deployment(~chains=[chain(1)], ~storage=clickHouseBesidePostgres)

describe("Resuming a chain against the stored config", () => {
  Migration.it(
    "Resumes an unchanged config",
    ~deployed,
    ~edited=deployment(~chains=[chain(1)]),
    ~expected=Resumed([1]),
  )

  // config.yaml's spelling of an address is normalized before it's compared
  // with the stored one, so a recased or wrongly checksummed address is the
  // same address.
  Migration.it(
    "Resumes when only an address's casing changed",
    ~deployed=deployment(
      ~chains=[chain(1, ~addresses=["0xa2F6E6029638cCb484A2ccb6414499aD3e825CaC"])],
    ),
    ~edited=deployment(
      ~chains=[chain(1, ~addresses=["0xA2f6e6029638ccb484a2ccb6414499ad3e825CAC"])],
    ),
    ~expected=Resumed([1]),
  )

  Migration.it(
    "Resumes when address_format: lowercase config switches an address to its checksum",
    ~deployed=deployment(
      ~addressFormat="lowercase",
      ~chains=[chain(1, ~addresses=["0xa2f6e6029638ccb484a2ccb6414499ad3e825cac"])],
    ),
    ~edited=deployment(
      ~addressFormat="lowercase",
      ~chains=[chain(1, ~addresses=["0xa2F6E6029638cCb484A2ccb6414499aD3e825CaC"])],
    ),
    ~expected=Resumed([1]),
  )

  Migration.it(
    "Resumes when only how the chain is reached or paced changed",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~rpc="https://other-rpc.example.test", ~blockLag=5)]),
    ~expected=Resumed([1]),
  )

  // Not stored: after the first sync it only filters addresses registered from
  // then on.
  Migration.it(
    "Resumes when a contract's start block changed",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~contractStartBlock=50)]),
    ~expected=Resumed([1]),
  )

  // `latest` is whatever it resolved to when the chain was first stored.
  Migration.it(
    "Resumes when a start block became latest",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~startBlock="latest")]),
    ~expected=Resumed([1]),
  )

  Migration.it(
    "Refuses a changed start block",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~startBlock="2")]),
    ~expected=Refused(["chains.1.startBlock"]),
  )

  Migration.it(
    "Refuses an added end block",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~endBlock=1000)]),
    ~expected=Refused(["chains.1.endBlock"]),
  )

  Migration.it(
    "Refuses a changed end block",
    ~deployed=deployment(~chains=[chain(1, ~endBlock=1000)]),
    ~edited=deployment(~chains=[chain(1, ~endBlock=2000)]),
    ~expected=Refused(["chains.1.endBlock"]),
  )

  Migration.it(
    "Refuses a changed max reorg depth",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~maxReorgDepth=10)]),
    ~expected=Refused(["chains.1.maxReorgDepth"]),
  )

  Migration.it(
    "Refuses an added address, naming it",
    ~deployed,
    ~edited=deployment(~chains=[chain(1, ~addresses=[address(1), address(2)])]),
    ~expected=Refused([`chains.1.contracts.Token.addresses.${address(2)}`]),
  )

  Migration.it(
    "Refuses a removed address, naming it",
    ~deployed=deployment(~chains=[chain(1, ~addresses=[address(1), address(2)])]),
    ~edited=deployment(~chains=[chain(1)]),
    ~expected=Refused([`chains.1.contracts.Token.addresses.${address(2)}`]),
  )

  Migration.it(
    "Refuses an added entity",
    ~deployed,
    ~edited=deployment(~chains=[chain(1)], ~schema=schema ++ "\ntype Extra {\n  id: ID!\n}\n"),
    ~expected=Refused(["entities[1]"]),
  )

  Migration.it(
    "Refuses a renamed indexer",
    ~deployed,
    ~edited=deployment(~name="renamed", ~chains=[chain(1)]),
    ~expected=Refused(["name"]),
  )
})

describe("Changing the chains of a deployment", () => {
  let withChain137 = deployment(~chains=[chain(1), chain(137)])

  Migration.it(
    "Adds a new chain that envio start --chain names alone",
    ~deployed,
    ~edited=withChain137,
    ~chains=[137],
    ~expected=Resumed([1, 137]),
  )

  Migration.it(
    "Leaves a new chain to its own process",
    ~deployed,
    ~edited=withChain137,
    ~chains=[1],
    ~expected=Resumed([1]),
  )

  Migration.it(
    "Refuses a new chain in a run that doesn't name it alone",
    ~deployed,
    ~edited=withChain137,
    ~expected=Refused(["chains.137"]),
  )

  Migration.it(
    "Refuses two new chains in one process",
    ~deployed,
    ~edited=deployment(~chains=[chain(1), chain(10), chain(137)]),
    ~chains=[10, 137],
    ~expected=Refused(["chains.10", "chains.137"]),
  )

  Migration.it(
    "Refuses a new chain that brings a new contract",
    ~deployed,
    ~edited=deployment(
      ~chains=[chain(1), chain(137, ~contract="Vault")],
      ~contracts=["Token", "Vault"],
    ),
    ~chains=[137],
    ~expected=Refused(["evm.contracts.Vault", "contracts"]),
  )

  Migration.it(
    "Refuses a new chain alongside another change",
    ~deployed,
    ~edited=deployment(
      ~chains=[chain(1), chain(137)],
      ~schema=schema ++ "\ntype Extra {\n  id: ID!\n}\n",
    ),
    ~chains=[137],
    ~expected=Refused(["entities[1]"]),
  )

  Migration.it(
    "Refuses a dropped chain",
    ~deployed=withChain137,
    ~edited=deployed,
    ~expected=Refused(["chains.137"]),
  )

  // A process answers for its own chains: the one whose settings changed is
  // refused by the process that drives it.
  let with137Moved = deployment(~chains=[chain(1), chain(137, ~startBlock="2")])

  Migration.it(
    "Resumes a chain's process while another chain's settings changed",
    ~deployed=withChain137,
    ~edited=with137Moved,
    ~chains=[1],
    ~expected=Resumed([1, 137]),
  )

  Migration.it(
    "Refuses the changed chain's own process",
    ~deployed=withChain137,
    ~edited=with137Moved,
    ~chains=[137],
    ~expected=Refused(["chains.137.startBlock"]),
  )

  Migration.it(
    "Takes a chain's changed settings and addresses when --restart starts it over",
    ~deployed=withChain137,
    ~edited=deployment(
      ~chains=[
        chain(1),
        chain(137, ~startBlock="2", ~endBlock=90, ~maxReorgDepth=10, ~addresses=[address(2)]),
      ],
    ),
    ~chains=[137],
    ~reset=true,
    ~expected=Resumed([1, 137]),
  )

  Migration.it(
    "Adds new chains that --restart names, several at once included",
    ~deployed,
    ~edited=deployment(~chains=[chain(1), chain(10), chain(137)]),
    ~chains=[10, 137],
    ~reset=true,
    ~expected=Resumed([1, 10, 137]),
  )

  Migration.it(
    "Refuses to start a chain over alongside a change every chain shares",
    ~deployed=withChain137,
    ~edited=deployment(
      ~chains=[chain(1), chain(137)],
      ~schema=schema ++ "\ntype Extra {\n  id: ID!\n}\n",
    ),
    ~chains=[137],
    ~reset=true,
    ~expected=Refused(["entities[1]"]),
  )
})

let refusalAfterLosing = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t, lose) => {
  source.resolveGetHeightOrThrow(100)
  await source.respondUpTo(100)
  await indexer.waitUntilReady()
  await indexer.waitUntilIdle()
  await lose()
  switch await indexer.restart() {
  | _ => None
  | exception JsExn(e) => e->JsExn.message
  }
}

describe("Changing which stores keep the data", () => {
  Migration.it(
    "Refuses ClickHouse added beside a Postgres deployment",
    ~deployed=deployment(~chains=[chain(1)], ~storage=postgresAlone),
    ~edited=paired,
    ~expected=Refused(["storage.clickhouse"]),
  )

  // As when ENVIO_CLICKHOUSE_DATABASE names another database, or ClickHouse's
  // setup died before it finished.
  paired->Scenario.it(
    "Refuses a Postgres whose ClickHouse lost what it was indexed alongside",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let refusal = await refusalAfterLosing(
        ~indexer,
        ~source=source(1),
        () => TestClickHouse.drop(~database=TestClickHouse.currentDatabase()),
      )

      t.expect(refusal).toEqual(
        Some(`ClickHouse doesn't hold the indexed data that Postgres does: ENVIO_CLICKHOUSE_DATABASE names another database than the one indexed alongside this ENVIO_PG_SCHEMA, or setting it up didn't finish.

Pick one:
  1. Point ENVIO_CLICKHOUSE_DATABASE at the database indexed alongside it  # resume indexing where it left off
  2. envio dev --restart                                                   # delete all indexed data and start over`),
      )
    },
  )

  // As when ENVIO_PG_SCHEMA names another schema, or the schema was dropped.
  paired->Scenario.it(
    "Refuses a ClickHouse whose Postgres is gone",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let refusal = await refusalAfterLosing(
        ~indexer,
        ~source=source(1),
        () =>
          indexer.usePostgresSql(
            async sql => {
              let _ = await sql->Sql.queryForTests(`DROP SCHEMA "${indexer.pgSchema}" CASCADE;`)
            },
          ),
      )

      t.expect(refusal).toEqual(
        Some(`ClickHouse holds indexed data that Postgres has none of: ENVIO_PG_SCHEMA names another schema than the one it was indexed alongside, or that schema was dropped.

Pick one:
  1. Point ENVIO_PG_SCHEMA at the schema it was indexed alongside  # resume indexing where it left off
  2. envio dev --restart                                           # delete what ClickHouse holds, whichever indexer wrote it, and start over
  3. Point ENVIO_CLICKHOUSE_DATABASE at a new database             # keep the existing data and index from scratch`),
      )
    },
  )
})

let storageLines = switch IndexerRunner.selectedBackend {
| #postgres => "       ENVIO_PG_SCHEMA=<new_schema> \\"
| #clickhouse
| #both => "       ENVIO_PG_SCHEMA=<new_schema> \\\n       ENVIO_CLICKHOUSE_DATABASE=<new_db> \\"
}

describe("What a refused restart tells the operator", () => {
  deployed->Scenario.it(
    "Names every change and the ways forward, and logs nothing else about it",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({items: [], latestFetchedBlockNumber: 100}),
        },
      ])
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(
          ~chains=[chain(1, ~endBlock=1000, ~maxReorgDepth=10)],
        ).config->Scenario.withScriptedSources(~sources=[(1, source)])
      let logged = indexer.infoAndAboveLogs()->Array.length

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(
        (refusal, indexer.infoAndAboveLogs()->Array.slice(~start=logged)),
        ~message="The refusal is the whole of what the operator reads: it isn't also logged as a storage failure",
      ).toEqual((
        Some(
          `The following config changes are incompatible with the existing indexer data:

    - chains.1.endBlock
    - chains.1.maxReorgDepth

Pick one:
  1. Revert the changes above  # resume indexing where it left off
  2. envio dev --restart       # delete all indexed data and start over
  3. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`,
        ),
        [
          (
            {
              msg: "Found existing indexer storage.",
              params: dict{},
            }: IndexerRunner.logEntry
          ),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1830
  deployed->Scenario.it(
    "Offers to add a new chain under its own process when that is the only change",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(~chains=[chain(1), chain(137)]).config->Scenario.withScriptedSources(
          ~sources=[(1, source), (137, ScriptedSource.make(Scenario.defaultMethods, ~chainId=137))],
        )

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(refusal).toEqual(
        Some(
          `The following config changes are incompatible with the existing indexer data:

    - chains.137

Pick one:
  1. envio start --chain 137   # add the chain to this database, keeping what's already indexed
  2. Revert the changes above  # resume indexing where it left off
  3. envio dev --restart       # delete all indexed data and start over
  4. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`,
        ),
      )
    },
  )

  deployed->Scenario.it(
    "Offers a process per chain when several new chains are the only change",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(~chains=[chain(1), chain(10), chain(137)]).config->Scenario.withScriptedSources(
          ~sources=[
            (1, source),
            (10, ScriptedSource.make(Scenario.defaultMethods, ~chainId=10)),
            (137, ScriptedSource.make(Scenario.defaultMethods, ~chainId=137)),
          ],
        )

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(refusal).toEqual(
        Some(
          `The following config changes are incompatible with the existing indexer data:

    - chains.10
    - chains.137

Pick one:
  1. Add the new chains to this database, keeping what's already indexed, one process per chain:
       envio start --chain 10
       envio start --chain 137
  2. Revert the changes above  # resume indexing where it left off
  3. envio dev --restart       # delete all indexed data and start over
  4. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`,
        ),
      )
    },
  )

  // https://github.com/enviodev/hyperindex/issues/2014
  [
    (
      "Offers to reset the only chain whose settings changed",
      [chain(1), chain(137, ~startBlock="2")],
      ["chains.137.startBlock"],
    ),
    (
      "Offers to reset the only chain whose addresses changed",
      [chain(1), chain(137, ~addresses=[address(2)])],
      [
        `chains.137.contracts.Token.addresses.${address(1)}`,
        `chains.137.contracts.Token.addresses.${address(2)}`,
      ],
    ),
  ]->Array.forEach(((name, chains, changedPaths)) =>
    deployment(~chains=[chain(1), chain(137)])->Scenario.it(
      name,
      ~sources=[{chain: 1}, {chain: 137}],
      ~supervised=false,
      async (~t, ~indexer, ~source) => {
        let _ = await [1, 137]
        ->Array.map(
          async chain => {
            source(chain).resolveGetHeightOrThrow(100)
            await source(chain).respondUpTo(100)
          },
        )
        ->Promise.all
        await indexer.waitUntilReady()
        await indexer.waitUntilIdle()
        let config =
          deployment(~chains).config->Scenario.withScriptedSources(
            ~sources=[(1, source(1)), (137, source(137))],
          )

        let refusal = switch await indexer.restart(~config, ()) {
        | _ => None
        | exception JsExn(e) => e->JsExn.message
        }

        t.expect(refusal->Option.map(IndexerRunner.stripLogsLink)).toEqual(
          Some(
            `The following config changes are incompatible with the existing indexer data:

${changedPaths->Array.map(path => `    - ${path}`)->Array.join("\n")}

Pick one:
  1. Revert the changes above           # resume indexing where it left off
  2. envio start --chain 137 --restart  # delete the data of only the chains it names and index them again
  3. envio dev --restart                # delete all indexed data and start over
  4. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`,
          ),
        )
      },
    )
  )

  // The entity change sits in a tier below the chains, so the refusal names
  // only the chain, yet an `envio start --chain 137` would be refused for it.
  deployed->Scenario.it(
    "Doesn't offer to add a new chain when another change rides along with it",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(
          ~chains=[chain(1), chain(137)],
          ~schema=schema ++ "\ntype Extra {\n  id: ID!\n}\n",
        ).config->Scenario.withScriptedSources(
          ~sources=[(1, source), (137, ScriptedSource.make(Scenario.defaultMethods, ~chainId=137))],
        )

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(refusal).toEqual(
        Some(
          `The following config changes are incompatible with the existing indexer data:

    - chains.137

Pick one:
  1. Revert the changes above  # resume indexing where it left off
  2. envio dev --restart       # delete all indexed data and start over
  3. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`,
        ),
      )
    },
  )

  // An `envio start --chain` against diverged storage is refused before it
  // adds anything.
  paired->Scenario.it(
    "Doesn't offer to add a new chain to storage whose ClickHouse diverged",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      await TestClickHouse.drop(~database=TestClickHouse.currentDatabase())
      let config =
        deployment(
          ~chains=[chain(1), chain(137)],
          ~storage=clickHouseBesidePostgres,
        ).config->Scenario.withScriptedSources(
          ~sources=[(1, source), (137, ScriptedSource.make(Scenario.defaultMethods, ~chainId=137))],
        )

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(refusal).toEqual(
        Some(`The following config changes are incompatible with the existing indexer data:

    - chains.137

Pick one:
  1. Revert the changes above  # resume indexing where it left off
  2. envio dev --restart       # delete all indexed data and start over
  3. Run a second indexer alongside this one to keep both datasets:
       ENVIO_PG_SCHEMA=<new_schema> \\
       ENVIO_CLICKHOUSE_DATABASE=<new_db> \\
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev`),
      )
    },
  )

  // `projectFlags` is what the CLI hands over for `envio dev --directory indexer
  // --config config.head.yaml`.
  deployed->Scenario.it(
    "Repeats the flags that found the project in every command it prints",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({items: [], latestFetchedBlockNumber: 100}),
        },
      ])
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(
          ~chains=[chain(1, ~endBlock=1000)],
          ~overrides={dev: true, projectFlags: "--directory indexer --config config.head.yaml"},
        ).config->Scenario.withScriptedSources(~sources=[(1, source)])

      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      }

      t.expect(refusal).toEqual(
        Some(
          `The following config changes are incompatible with the existing indexer data:

    - chains.1.endBlock

Pick one:
  1. Revert the changes above                                           # resume indexing where it left off
  2. envio dev --restart --directory indexer --config config.head.yaml  # delete all indexed data and start over
  3. Run a second indexer alongside this one to keep both datasets:
${storageLines}
       ENVIO_INDEXER_PORT=<new_port> \\
       envio dev --directory indexer --config config.head.yaml`,
        ),
      )
    },
  )
})

// A chain's config addresses sit in the address table among every registered
// one, which only that chain's own resume reads. What `prepare` checks before
// it resumes anything leaves them out.
describe("Checking a chain's config addresses where it resumes", () => {
  let refusalOf = async restarting =>
    switch await restarting {
    | _ => None
    | exception JsExn(e) => e->JsExn.message
    }

  deployed->Scenario.it(
    "Adds a new chain beside a changed address, and refuses the address once its chain resumes",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let config =
        deployment(
          ~chains=[chain(1, ~addresses=[address(2)]), chain(137)],
        ).config->Scenario.withScriptedSources(
          ~sources=[(1, source), (137, ScriptedSource.make(Scenario.defaultMethods, ~chainId=137))],
        )

      let plain = await refusalOf(indexer.restart(~config, ()))
      let addedChain = await indexer.restart(~config, ~chains=[ChainId.fromInt(137)], ())
      let resumed = await refusalOf(addedChain.restart(~config, ()))

      t.expect((
        plain->Option.map(Migration.outcomeOfRefusal),
        plain->Option.mapOr(false, message => message->String.includes("envio start --chain 137")),
        resumed->Option.map(Migration.outcomeOfRefusal),
      )).toEqual((
        Some(Migration.Refused(["chains.137"])),
        true,
        Some(
          Migration.Refused([
            `chains.1.contracts.Token.addresses.${address(1)}`,
            `chains.1.contracts.Token.addresses.${address(2)}`,
          ]),
        ),
      ))
    },
  )

  // A resume refused on its config addresses has only read: ClickHouse keeps
  // what lies past Postgres's commit, which a trim would have taken.
  paired->Scenario.it(
    "Trims nothing from ClickHouse for a resume it refuses",
    ~sources=[{chain: 1}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.respondUpTo(100)
      await indexer.waitUntilReady()
      await indexer.waitUntilIdle()
      let database = TestClickHouse.currentDatabase()
      let _ = await TestClickHouse.query(
        `INSERT INTO \`${database}\`.\`envio_checkpoints\` (\`id\`, \`chain_id\`, \`block_number\`, \`block_hash\`, \`events_processed\`) VALUES (999999999, 1, 999, NULL, 1)`,
      )
      let config =
        deployment(
          ~chains=[chain(1, ~addresses=[address(2)])],
          ~storage=clickHouseBesidePostgres,
        ).config->Scenario.withScriptedSources(~sources=[(1, source)])

      let refusal = await refusalOf(indexer.restart(~config, ()))
      let orphans = await TestClickHouse.query(
        `SELECT count() FROM \`${database}\`.\`envio_checkpoints\` WHERE \`id\` = 999999999 FORMAT TabSeparated`,
      )

      t.expect((refusal->Option.map(Migration.outcomeOfRefusal), orphans->String.trim)).toEqual((
        Some(
          Migration.Refused([
            `chains.1.contracts.Token.addresses.${address(1)}`,
            `chains.1.contracts.Token.addresses.${address(2)}`,
          ]),
        ),
        "1",
      ))
    },
  )
})
