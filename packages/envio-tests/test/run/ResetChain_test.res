open Vitest

// `envio start --chain <id> --restart` deletes what one chain indexed and indexes
// it again from its start block, in a database whose other chains keep their
// data and may go on indexing meanwhile.
// https://github.com/enviodev/hyperindex/issues/2014

let handlers = `
import { indexer, createEffect, S } from "envio";

const price = createEffect(
  { name: "price", input: S.string, output: S.string, rateLimit: false, cache: true, crossChain: false },
  async ({ input, context }) => input + " on " + context.chain.id,
);
const symbol = createEffect(
  { name: "symbol", input: S.string, output: S.string, rateLimit: false, cache: true, crossChain: true },
  async ({ input }) => input,
);
const notify = createEffect(
  {
    name: "notify",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: S.string,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }, giveUpAfter: "never" },
  },
  async () => {},
);

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Token.add(event.params.token);
});

indexer.onEvent({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  const id = "token-" + event.block.number;
  await context.effect(price, id);
  await context.effect(symbol, id);
  context.effect(notify, id);
  await context.Token.getWhere({ symbol: { _eq: "TKN" } });
  context.Token.set({ id, owner: "owner", symbol: "TKN" });
});
`

let schema = `
type Token {
  id: ID!
  owner: String! @index
  symbol: String!
}
`

let configYaml = (~startBlock137=1) => {
  let chain = (id, ~startBlock) =>
    `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: ${startBlock->Int.toString}
    contracts:
      - name: Factory
        address: "0x0000000000000000000000000000000000000001"
      - name: Token
`
  `
name: reset-chain
disable_default_cross_chain: true
raw_events: true
contracts:
  - name: Factory
    events:
      - event: Created(address token)
  - name: Token
    events:
      - event: Transfer()
chains:${chain(1, ~startBlock=1)}${chain(137, ~startBlock=startBlock137)}`
}

let scenario = Scenario.make(~configYaml=configYaml(), ~schema, ~handlers)

let created = (~blockNumber): ScriptedSource.itemMock => {
  event: "Factory.Created",
  blockNumber,
  logIndex: 0,
  srcAddress: "0x0000000000000000000000000000000000000001",
  params: dict{
    "token": `0x${blockNumber->Int.toString->String.padStart(40, "0")}`->(
      Utils.magic: string => unknown
    ),
  },
}

let indexToHead = async (source: ScriptedSource.t, ~blockNumber) => {
  source.resolveGetHeightOrThrow(100)
  await source.expectItemsQueries([
    {
      coversBlock: blockNumber,
      reply: Respond({items: [created(~blockNumber)], latestFetchedBlockNumber: 100}),
    },
  ])
  // The address the event registered is fetched from its own block on.
  await source.respondUpTo(100)
}

let indexBothChains = async (
  indexer: IndexerRunner.t,
  ~source: (int, ~index: int=?) => ScriptedSource.t,
) => {
  let _ = await Promise.all2((
    source(1)->indexToHead(~blockNumber=5),
    source(137)->indexToHead(~blockNumber=5),
  ))
  await indexer.waitUntilReady()
  await indexer.waitUntilIdle()
  await indexer.stop()
}

type token = {id: string, @as("chainId") chainId: int}

// A ClickHouse read stops at the progress its own run knew of, so the rows of
// every chain are read by a run of every chain.
let tokens = async (indexer: IndexerRunner.t) => {
  let rows: array<token> = await indexer.query("Token")
  rows
  ->Array.map(({id, chainId}) => `${chainId->Int.toString} ${id}`)
  ->Array.toSorted(String.compare)
}

let addresses = async (indexer: IndexerRunner.t) =>
  (await indexer.queryAddresses())
  ->Array.map(row => `${row.chainId->ChainId.toString} ${row.contractName}`)
  ->Array.toSorted(String.compare)

// Every table holding rows of the chain, with those rows as text. Tables are
// found by their chain column, so one a later change adds is covered too.
let rowsOfChain = async (sql, ~pgSchema, ~chainId) => {
  let id = chainId->Int.toString
  let tables: array<{
    "name": string,
    "column": string,
  }> = await sql->Sql.queryForTests(
    `SELECT c.table_name::text AS "name", c.column_name::text AS "column"
     FROM information_schema.columns c
     JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = '${pgSchema}' AND t.table_type = 'BASE TABLE'
       AND (c.column_name IN ('chain_id', 'chainId') OR (c.table_name = 'envio_chains' AND c.column_name = 'id'))
     ORDER BY c.table_name`,
  )
  let effectCaches: array<{
    "name": string,
    "column": string,
  }> = await sql->Sql.queryForTests(
    `SELECT table_name::text AS "name", '' AS "column" FROM information_schema.tables
     WHERE table_schema = '${pgSchema}' AND table_name LIKE 'envio\\_${id}\\_effect\\_%'`,
  )
  let rows = []
  for index in 0 to tables->Array.length - 1 {
    let table = tables->Array.getUnsafe(index)
    let found: array<{
      "row": string,
    }> = await sql->Sql.queryForTests(
      `SELECT t::text AS "row" FROM "${pgSchema}"."${table["name"]}" t WHERE "${table["column"]}" = ${id} ORDER BY 1`,
    )
    if found->Array.length > 0 {
      rows->Array.push((table["name"], found->Array.map(row => row["row"])))
    }
  }
  for index in 0 to effectCaches->Array.length - 1 {
    let table = effectCaches->Array.getUnsafe(index)
    let found: array<{
      "row": string,
    }> = await sql->Sql.queryForTests(
      `SELECT t::text AS "row" FROM "${pgSchema}"."${table["name"]}" t ORDER BY 1`,
    )
    rows->Array.push((table["name"], found->Array.map(row => row["row"])))
  }
  rows
}

let tableNames = rows => rows->Array.map(((name, _)) => name)

let chain137 = [ChainId.fromInt(137)]

// Every index of the Token table and its partitions, as "<table> btree (<columns>)".
let tokenIndexes = async (indexer: IndexerRunner.t) => {
  let rows: array<{
    "name": string,
  }> = await indexer.postgresClient()->Sql.queryForTests(
    `SELECT tablename || ' ' || regexp_replace(indexdef, '.* USING ', '') AS "name" FROM pg_indexes
     WHERE schemaname = '${indexer.pgSchema}' AND tablename IN ('Token', 'Token$1', 'Token$137') ORDER BY 1`,
  )
  rows->Array.map(row => row["name"])
}

describe("envio start --chain --restart", () => {
  scenario->Scenario.it(
    "deletes everything the chain stored and nothing of the other chain",
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)

      let read = async chainId => {
        let rows = ref([])
        await indexer.usePostgresSql(
          async sql => rows := (await sql->rowsOfChain(~pgSchema=indexer.pgSchema, ~chainId)),
        )
        rows.contents
      }
      let (chain1Before, chain137Before) = (await read(1), await read(137))

      let _ = await indexer.restart(~chains=chain137, ~reset=true, ())

      let (chain1After, chain137After) = (await read(1), await read(137))
      await indexer.usePostgresSql(
        async _ =>
          t.expect((
            chain137Before->tableNames,
            chain137After->Array.map(((name, rows)) => (name, rows->Array.length)),
            chain1After,
          )).toEqual((
            [
              "Token",
              "Token$137",
              "envio_addresses",
              "envio_chains",
              "envio_checkpoints",
              "envio_deliveries",
              "envio_history_Token",
              "raw_events",
              "envio_137_effect_price",
            ],
            // The address config.yaml lists, and the chain's own fresh row.
            [("envio_addresses", 1), ("envio_chains", 1), ("envio_137_effect_price", 0)],
            chain1Before,
          )),
      )
      t.expect(
        (await indexer.queryChains())->Array.map(
          row => (row.id->ChainId.toInt, row.progressBlock, row.readyAt->Option.isSome),
        ),
      ).toEqual([(1, 100, true), (137, -1, false)])
    },
  )

  scenario->Scenario.it(
    "indexes the chain again from its start block while the other chain's process keeps indexing",
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)

      let other = await indexer.sibling(~chains=[ChainId.fromInt(1)])
      let reset = await indexer.restart(~chains=chain137, ~reset=true, ())
      let _ = await Promise.all2((
        // The reset chain's history now has its event in an earlier block.
        source(137)->indexToHead(~blockNumber=3),
        (
          async () => {
            source(1).resolveGetHeightOrThrow(110)
            await source(1).expectItemsQueries([
              {
                coversBlock: 105,
                reply: Respond({items: [created(~blockNumber=105)], latestFetchedBlockNumber: 110}),
              },
            ])
            await source(1).respondUpTo(110)
          }
        )(),
      ))
      await reset.waitUntilReady()
      await reset.waitUntilIdle()
      await other.waitUntilIdle()
      await other.stop()

      let logs = reset.infoAndAboveLogs()
      // A later start without --restart continues from there.
      let whole = await reset.restart()
      t.expect((
        await whole->tokens,
        (await whole.queryChains())->Array.map(row => (row.id->ChainId.toInt, row.progressBlock)),
        await whole->addresses,
        logs->Array.filter(({msg}) => msg->String.includes("again from")),
      )).toEqual((
        ["1 token-105", "1 token-5", "137 token-3"],
        [(1, 110), (137, 100)],
        ["1 Factory", "1 Token", "1 Token", "137 Factory", "137 Token"],
        [
          (
            {
              msg: "Deleting the data of the chains named with --chain, to index them again from their start block. The other chains keep theirs.",
              params: dict{"chainIds": JSON.Encode.array([JSON.Encode.int(137)])},
            }: IndexerRunner.logEntry
          ),
        ],
      ))
    },
  )

  scenario->Scenario.it(
    "doesn't wait for a write another chain's process is in the middle of",
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)
      let {pgSchema} = indexer
      // One connection, so every statement is in the same transaction.
      let sibling = indexer.postgresClient(~maxConnections=1, ())
      let run = async statement => {
        let _: array<unknown> = await sibling->Sql.queryForTests(statement)
      }
      await run("BEGIN")
      await indexer.usePostgresSql(
        _ =>
          run(
            `INSERT INTO "${pgSchema}"."Token" ("id", "owner", "symbol", "chainId") VALUES ('open', 'owner', 'TKN', 1)`,
          ),
      )
      await run(`UPDATE "${pgSchema}".envio_chains SET progress_block = 101 WHERE id = 1`)

      let _ = await indexer.restart(~chains=chain137, ~reset=true, ())
      await run("COMMIT")

      t.expect(
        (await indexer.queryChains())->Array.map(row => (row.id->ChainId.toInt, row.progressBlock)),
      ).toEqual([(1, 101), (137, -1)])
    },
  )

  // Backfilling into a table that keeps its indexes is several times slower.
  // `owner` is indexed by the schema, `symbol` by the handler's getWhere.
  scenario->Scenario.it(
    "drops the chain's indexes and builds them again once it has caught up",
    ~unsupported=[{backend: #clickhouse, reason: "asserts against a Postgres entity table"}],
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)
      let before = await indexer->tokenIndexes

      let reset = await indexer.restart(~chains=chain137, ~reset=true, ())
      let emptied = await indexer->tokenIndexes
      await source(137)->indexToHead(~blockNumber=3)
      await reset.waitUntilReady()

      t.expect((before, emptied, await indexer->tokenIndexes)).toEqual((
        [
          "Token btree (id, \"chainId\")",
          "Token$1 btree (id, \"chainId\")",
          "Token$1 btree (owner)",
          "Token$1 btree (symbol)",
          "Token$137 btree (id, \"chainId\")",
          "Token$137 btree (owner)",
          "Token$137 btree (symbol)",
        ],
        [
          "Token btree (id, \"chainId\")",
          "Token$1 btree (id, \"chainId\")",
          "Token$1 btree (owner)",
          "Token$1 btree (symbol)",
          "Token$137 btree (id, \"chainId\")",
        ],
        before,
      ))
    },
  )

  // As `envio start --restart` does for every chain: the outputs saved in
  // `.envio/cache` are loaded again, and the rest are gone.
  scenario->Scenario.it(
    "loads the chain's saved effect cache again and leaves the caches chains share",
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)
      await indexer.dumpEffectCache()
      let caches = ["envio_effect_symbol", "envio_1_effect_price", "envio_137_effect_price"]
      let {pgSchema} = indexer
      let client = indexer.postgresClient()
      let inputsByCache = async () => {
        let inputs = await caches
        ->Array.map(
          async cache => {
            let rows: array<{
              "id": string,
            }> = await client->Sql.queryForTests(
              `SELECT id::text AS "id" FROM "${pgSchema}"."${cache}" ORDER BY 1`,
            )
            (cache, rows->Array.map(row => row["id"]))
          },
        )
        ->Promise.all
        inputs->Dict.fromArray
      }
      // An output in each cache that no saved file holds.
      let _ = await caches
      ->Array.map(
        cache =>
          indexer.queryInternalTables(
            `INSERT INTO "${pgSchema}"."${cache}" (id, output) SELECT 'unsaved', output FROM "${pgSchema}"."${cache}" LIMIT 1`,
          ),
      )
      ->Promise.all

      let before = await inputsByCache()
      let reset = await indexer.restart(~chains=chain137, ~reset=true, ())
      let after = await inputsByCache()

      let saved = key => before->Dict.getUnsafe(key)->Array.filter(id => id !== "unsaved")
      t.expect((
        saved("envio_137_effect_price")->Array.length,
        reset.infoAndAboveLogs()
        ->Array.map(({msg}) => msg)
        ->Array.filter(msg => msg->String.includes("upload")),
        after,
      )).toEqual((
        1,
        ["Successfully uploaded cache."],
        dict{
          "envio_effect_symbol": before->Dict.getUnsafe("envio_effect_symbol"),
          "envio_1_effect_price": before->Dict.getUnsafe("envio_1_effect_price"),
          "envio_137_effect_price": saved("envio_137_effect_price"),
        },
      ))
    },
  )

  scenario->Scenario.it(
    "deletes nothing when it fails part way",
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)
      let {pgSchema} = indexer
      // Fails the last statement of the reset's transaction.
      await indexer.queryInternalTables(
        `CREATE FUNCTION "${pgSchema}".refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;`,
      )
      await indexer.queryInternalTables(
        `CREATE TRIGGER refuse BEFORE TRUNCATE ON "${pgSchema}".envio_137_effect_price EXECUTE FUNCTION "${pgSchema}".refuse();`,
      )
      let client = indexer.postgresClient()
      let stored = () => client->rowsOfChain(~pgSchema, ~chainId=137)
      let before = await stored()

      let failed = switch await indexer.restart(~chains=chain137, ~reset=true, ()) {
      | _ => false
      | exception _ => true
      }

      t.expect((failed, await stored())).toEqual((true, before))
    },
  )

  scenario->Scenario.it(
    "deletes the chain's ClickHouse rows, on the next start when the reset died before it could",
    ~unsupported=[{backend: #postgres, reason: "asserts against a ClickHouse server"}],
    ~sources=[{chain: 1}, {chain: 137}],
    ~supervised=false,
    async (~t, ~indexer, ~source) => {
      await indexer->indexBothChains(~source)
      let rowsByChain = async () => {
        let database = TestClickHouse.currentDatabase()
        let rows = await TestClickHouse.query(
          `SELECT 'checkpoints', chain_id, count() FROM \`${database}\`.\`envio_checkpoints\` GROUP BY chain_id
           UNION ALL SELECT 'tokens', chainId, count() FROM \`${database}\`.\`envio_history_Token\` GROUP BY chainId
           FORMAT TabSeparated`,
        )
        rows
        ->String.trim
        ->String.split("\n")
        ->Array.map(row => row->String.split("\t")->Array.join(" "))
        ->Array.toSorted(String.compare)
      }
      let before = await rowsByChain()
      // What Postgres holds once its half committed.
      await indexer.queryInternalTables(
        `UPDATE "${indexer.pgSchema}".envio_chains SET checkpoint_id = 0, progress_block = -1 WHERE id = 137`,
      )
      let _ = await indexer.restart(~chains=chain137, ())
      let resumed = await rowsByChain()

      t.expect((before->Array.length, resumed)).toEqual((
        4,
        before->Array.filter(row => !(row->String.includes(" 137 "))),
      ))
    },
  )
})
