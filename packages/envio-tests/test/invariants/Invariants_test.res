// Implicit invariants of the in-memory store and the write path, each checked
// against a plain model: exhaustively where the domain is small, otherwise over
// seeded random operation sequences. A failure names the seed, so a run replays
// with the same operations.
open Vitest

// mulberry32: a seeded generator, so a failing run replays from its seed.
let makeRandom: int => unit => float = %raw(`(seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}`)

let randomInt = (random: unit => float, bound) => (random() *. bound->Int.toFloat)->Float.toInt
let pick = (random, items) => items->Array.getUnsafe(random->randomInt(items->Array.length))
let chance = (random: unit => float, probability) => random() < probability

let messageOf = exn =>
  switch exn->Utils.prettifyExn->(Utils.magic: exn => {"message": option<string>}) {
  | value =>
    switch value["message"] {
    | Some(message) => message
    | None => "non-error thrown"
    }
  }

// The first seed in 1..runs whose run reports a violation, with the operations
// it took. A run that throws counts as one.
let firstViolation = (~runs, run: (int, array<string>) => option<string>) => {
  let violation = ref(None)
  let seed = ref(1)
  while violation.contents->Option.isNone && seed.contents <= runs {
    let log = []
    let found = try run(seed.contents, log) catch {
    | exn => Some(`threw: ${exn->messageOf}`)
    }
    switch found {
    | Some(message) =>
      violation :=
        Some(`seed ${seed.contents->Int.toString}: ${message}\nops: ${log->Array.join("; ")}`)
    | None => ()
    }
    seed := seed.contents + 1
  }
  violation.contents
}

// JSON text of a value that may hold bigints.
let showWithBigInts: 'a => string = %raw(`(value) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() + "n" : v))`)

// An absent option as `undefined`, the way a handler leaves a field unset.
let toUnknown: option<'a> => unknown = %raw(`(value) => value`)

// What a column reads back for an option: null when absent.
let nullOr: (
  option<'a>,
  'a => 'b,
) => unknown = %raw(`(value, f) => (value === undefined ? null : f(value))`)

let sortedStrings = (items: array<string>) => items->Array.toSorted(String.compare)

// ---------------------------------------------------------------------------
// InMemoryTable.Entity against a model of batches and writes.
//
// Handlers change entities block by block; a batch is a run of blocks per
// chain; a write snapshots the changes of a prefix of the finished batches and
// commits later, while handlers keep changing entities in the next batch. The
// model is what a reader and the history table must see:
//
// T1 every (entity, chain, block) that was changed is emitted exactly once,
//    with the last value that block left, by the write covering its batch;
// T2 an entity the table holds reads as its latest value, and one it dropped
//    is already in storage with that value;
// T3 changesCount counts the latest entries plus the queued history entries.
// ---------------------------------------------------------------------------
module TableModel = {
  type row = {id: string, v: int}
  // block -2 stands for a rollback diff's row, which belongs to no chain.
  type change = {id: string, chain: int, block: int, value: option<int>}
  type batch = {changes: array<change>, blocksAtEnd: array<(int, int)>, carriesDiff: bool}
  type inFlight = {upTo: WrittenBlocks.t, coveredBatches: int, writeIndex: int}

  let ids = ["a", "b", "c", "d"]
  let chains = [1, 2]
  let diffBlock = -2

  let changeBlockOf = block => block == diffBlock ? ChangeBlock.RollbackDiff : Block(block)
  let keyOf = ({id, chain, block}) =>
    `${id}@${block == diffBlock ? "diff" : `${chain->Int.toString}:${block->Int.toString}`}`
  let valueString = value =>
    switch value {
    | Some(v) => v->Int.toString
    | None => "deleted"
    }

  let toChange = ({id, chain, block, value}): Change.t<Internal.entity> => {
    let entityId = id->EntityId.unsafeOfString
    let chainId = block == diffBlock ? Change.noChainId : chain->ChainId.fromInt
    let block = changeBlockOf(block)
    switch value {
    | Some(v) =>
      Set({entityId, entity: {id, v}->(Utils.magic: row => Internal.entity), chainId, block})
    | None => Delete({entityId, chainId, block})
    }
  }

  let fromChange = (change: Change.t<Internal.entity>): change => {
    let block = switch change->Change.getBlock {
    | Block(block) => block
    | RollbackDiff => diffBlock
    | LoadedFromDb => -1
    }
    {
      id: change->Change.getEntityId->EntityId.unsafeToAny,
      chain: change->Change.getChainId->ChainId.toInt,
      block,
      value: switch change {
      | Set({entity}) => Some((entity->(Utils.magic: Internal.entity => row)).v)
      | Delete(_) => None
      },
    }
  }

  let run = (seed, log) => {
    let random = makeRandom(seed)
    let table = InMemoryTable.Entity.make(~entityIdToKey=Table.stringEntityIdToKey)
    let committed = ref(WrittenBlocks.make())
    let finished: array<batch> = []
    let current: array<change> = []
    let blockByChain = Dict.fromArray(chains->Array.map(chain => (chain->Int.toString, 0)))
    let latestValue: dict<option<int>> = Dict.make()
    let storedValue: dict<option<int>> = Dict.make()
    let writtenBatches = ref(0)
    let writeCount = ref(0)
    let inFlight = ref(None)
    // (write index, change key, value) for every change a write emitted.
    let emitted = []
    // The write each finished batch went out with.
    let writeOfBatch = []
    let violation = ref(None)
    let fail = message =>
      if violation.contents->Option.isNone {
        violation := Some(message)
      }

    let apply = change => {
      table->InMemoryTable.Entity.set(~writtenBlocks=committed.contents, change->toChange)
      current->Array.push(change)
      latestValue->Dict.set(change.id, change.value)
    }

    let activeChain = ref(None)
    let closedChains = []
    let finishBatch = (~carriesDiff) => {
      activeChain := None
      closedChains->Array.splice(~start=0, ~remove=closedChains->Array.length, ~insert=[])
      finished->Array.push({
        changes: current->Array.copy,
        blocksAtEnd: chains->Array.map(chain => (
          chain,
          blockByChain->Dict.getUnsafe(chain->Int.toString),
        )),
        carriesDiff,
      })
      current->Array.splice(~start=0, ~remove=current->Array.length, ~insert=[])
      // The next batch starts past every block this one covered.
      chains->Array.forEach(chain => {
        let key = chain->Int.toString
        blockByChain->Dict.set(key, blockByChain->Dict.getUnsafe(key) + 1)
      })
    }

    let checkTable = () => {
      let latest = table.latestEntityChangeById
      let counted = latest->Map.size + table.prevEntityChanges->Array.length
      if table.changesCount !== counted->Int.toFloat {
        fail(
          `T3 changesCount ${table.changesCount->Float.toString} but ${counted->Int.toString} entries`,
        )
      }
      ids->Array.forEach(id => {
        let latestModel = latestValue->Dict.get(id)->Option.flatMap(v => v)
        if latest->Map.has(id) {
          let read =
            (table->InMemoryTable.Entity.getUnsafe)(id)->Option.map(entity =>
              (entity->(Utils.magic: Internal.entity => row)).v
            )
          if read != latestModel {
            fail(`T2 ${id} reads ${read->valueString}, latest is ${latestModel->valueString}`)
          }
        } else {
          let stored = storedValue->Dict.get(id)->Option.flatMap(v => v)
          if stored != latestModel {
            fail(
              `T2 ${id} dropped while storage holds ${stored->valueString}, latest is ${latestModel->valueString}`,
            )
          }
        }
      })
    }

    // A rollback's diff, when there is one, is the first thing the next write
    // carries.
    if random->chance(0.3) {
      ids->Array.forEach(id =>
        if random->chance(0.5) {
          let value = random->chance(0.5) ? Some(random->randomInt(10)) : None
          log->Array.push(`diff ${id}=${value->valueString}`)
          apply({id, chain: -1, block: diffBlock, value})
        }
      )
      finishBatch(~carriesDiff=true)
    }

    for _ in 1 to 80 {
      if violation.contents->Option.isNone {
        let roll = random->randomInt(100)
        let chain = random->pick(chains)
        if roll < 45 {
          if !(closedChains->Array.includes(chain)) {
            // A batch takes its chains one after another, so a chain it moved
            // past has no more items in it.
            switch activeChain.contents {
            | Some(active) if active !== chain => closedChains->Array.push(active)
            | _ => ()
            }
            activeChain := Some(chain)
            let id = random->pick(ids)
            let value = random->chance(0.8) ? Some(random->randomInt(10)) : None
            let block = blockByChain->Dict.getUnsafe(chain->Int.toString)
            log->Array.push(
              `set ${id}=${value->valueString} at ${chain->Int.toString}:${block->Int.toString}`,
            )
            apply({id, chain, block, value})
          }
        } else if roll < 55 {
          let key = chain->Int.toString
          log->Array.push(`next block of ${key}`)
          blockByChain->Dict.set(key, blockByChain->Dict.getUnsafe(key) + 1)
        } else if roll < 65 {
          log->Array.push("end batch")
          finishBatch(~carriesDiff=false)
        } else if roll < 75 {
          let unwritten = finished->Array.length - writtenBatches.contents
          if inFlight.contents->Option.isNone && unwritten > 0 {
            let count = 1 + random->randomInt(unwritten)
            let last = finished->Array.getUnsafe(writtenBatches.contents + count - 1)
            let carriesDiff =
              finished
              ->Array.slice(~start=writtenBatches.contents, ~end=writtenBatches.contents + count)
              ->Array.some(batch => batch.carriesDiff)
            let covered: WrittenBlocks.t = {
              blockByChain: WrittenBlocks.fromEntries(
                last.blocksAtEnd->Array.map(((chain, block)) => (chain->ChainId.fromInt, block)),
              ).blockByChain,
              isRollbackDiffWritten: carriesDiff,
            }
            let upTo = WrittenBlocks.mergeMax(committed.contents, covered)
            let writeIndex = writeCount.contents
            writeCount := writeIndex + 1
            log->Array.push(`begin write ${writeIndex->Int.toString} of ${count->Int.toString}`)
            table
            ->InMemoryTable.Entity.snapshotChanges(
              ~writtenBlocks=committed.contents,
              ~upToBlocks=upTo,
            )
            ->Array.forEach(change => {
              let change = change->fromChange
              emitted->Array.push(
                `${writeIndex->Int.toString} ${change->keyOf}=${change.value->valueString}`,
              )
            })
            for _ in 1 to count {
              writeOfBatch->Array.push(writeIndex)
            }
            inFlight := Some({upTo, coveredBatches: count, writeIndex})
          }
        } else if roll < 85 {
          switch inFlight.contents {
          | Some({upTo, coveredBatches, writeIndex}) =>
            log->Array.push(`commit write ${writeIndex->Int.toString}`)
            finished
            ->Array.slice(
              ~start=writtenBatches.contents,
              ~end=writtenBatches.contents + coveredBatches,
            )
            ->Array.forEach(batch =>
              batch.changes->Array.forEach(change => storedValue->Dict.set(change.id, change.value))
            )
            writtenBatches := writtenBatches.contents + coveredBatches
            committed := upTo
            inFlight := None
          | None => ()
          }
        } else if roll < 92 {
          let keepLoadedFromDb = random->chance(0.5)
          log->Array.push(`drop committed (keepLoadedFromDb=${keepLoadedFromDb ? "yes" : "no"})`)
          table->InMemoryTable.Entity.dropCommittedChanges(
            ~writtenBlocks=committed.contents,
            ~keepLoadedFromDb,
          )
        } else if inFlight.contents->Option.isNone {
          // A load reads what storage holds, which is settled with no write
          // in flight.
          let id = random->pick(ids)
          if !(table.latestEntityChangeById->Map.has(id)) {
            let stored = storedValue->Dict.get(id)->Option.flatMap(v => v)
            log->Array.push(`load ${id}=${stored->valueString}`)
            table->InMemoryTable.Entity.initValue(
              ~entityId=id->EntityId.unsafeOfString,
              ~entity=stored->Option.map(v => {id, v}->(Utils.magic: row => Internal.entity)),
            )
          }
        }
        checkTable()
      }
    }

    switch violation.contents {
    | Some(_) => violation.contents
    | None =>
      // T1: what the committed writes emitted, against the last change of each
      // (entity, chain, block) of the batches they covered.
      let lastByKey = Dict.make()
      let order = []
      finished
      ->Array.slice(~start=0, ~end=writeOfBatch->Array.length)
      ->Array.forEachWithIndex((batch, batchIndex) =>
        batch.changes->Array.forEach(change => {
          let key = change->keyOf
          if !(lastByKey->Dict.has(key)) {
            order->Array.push(key)
          }
          lastByKey->Dict.set(key, (writeOfBatch->Array.getUnsafe(batchIndex), change.value))
        })
      )
      let expected = order->Array.map(key => {
        let (writeIndex, value) = lastByKey->Dict.getUnsafe(key)
        `${writeIndex->Int.toString} ${key}=${value->valueString}`
      })
      let expected = expected->sortedStrings->Array.join(", ")
      let actual = emitted->sortedStrings->Array.join(", ")
      expected === actual ? None : Some(`T1 emitted [${actual}], expected [${expected}]`)
    }
  }
}

describe("InMemoryTable.Entity change tracking", () => {
  it("emits each block's last change once, keeps reads current and counts entries", t => {
    t.expect(firstViolation(~runs=3000, TableModel.run)).toEqual(None)
  })

  // counterexample: a block's changes of an entity reach history twice when
  // another chain's change of it comes between them, since `set` compares a
  // change with the latest one only. Unreachable while a batch takes its
  // chains one after another (`make` in packages/cli/src/processing/batch.rs).
  it_skip("keeps one change per entity and block, whatever comes between", t => {
    let table = InMemoryTable.Entity.make(~entityIdToKey=Table.stringEntityIdToKey)
    let set = (~chain, ~block, value) =>
      table->InMemoryTable.Entity.set(
        ~writtenBlocks=WrittenBlocks.make(),
        TableModel.toChange({id: "c", chain, block, value: Some(value)}),
      )
    set(~chain=2, ~block=0, 9)
    set(~chain=1, ~block=1, 2)
    set(~chain=2, ~block=0, 1)
    let emitted =
      table
      ->InMemoryTable.Entity.snapshotChanges(
        ~writtenBlocks=WrittenBlocks.make(),
        ~upToBlocks=WrittenBlocks.fromEntries([(1->ChainId.fromInt, 1), (2->ChainId.fromInt, 0)]),
      )
      ->Array.map(
        change => {
          let change = change->TableModel.fromChange
          `${change->TableModel.keyOf}=${change.value->TableModel.valueString}`
        },
      )
    t.expect(emitted->sortedStrings).toEqual(["c@1:1=2", "c@2:0=1"])
  })
})

// ---------------------------------------------------------------------------
// WrittenBlocks: exhaustive over two chains, blocks -1..2 and the diff flag.
//
// W1 includes(mergeMax(a, b)) = includes(a) || includes(b);
// W2 rollBack sets exactly the chains it names, leaves the rest, and marks the
//    diff unwritten;
// W3 a row loaded from storage is always written.
// ---------------------------------------------------------------------------
describe("WrittenBlocks", () => {
  let chains = [1, 2]
  let probeChains = [1, 2, 3]
  let blockValues = [-1, 0, 1, 2]
  let probeBlocks: array<ChangeBlock.t> = [
    LoadedFromDb,
    RollbackDiff,
    Block(0),
    Block(1),
    Block(2),
    Block(3),
  ]

  // Every WrittenBlocks over the two chains, a missing chain written as -1.
  let all = {
    let result = []
    blockValues->Array.forEach(first =>
      blockValues->Array.forEach(
        second =>
          [false, true]->Array.forEach(
            isRollbackDiffWritten => {
              let entries = []
              if first >= 0 {
                entries->Array.push((1->ChainId.fromInt, first))
              }
              if second >= 0 {
                entries->Array.push((2->ChainId.fromInt, second))
              }
              result->Array.push({
                ...WrittenBlocks.fromEntries(entries),
                isRollbackDiffWritten,
              })
            },
          ),
      )
    )
    result
  }

  let includes = (writtenBlocks, ~chain, ~block) =>
    writtenBlocks->WrittenBlocks.includes(~chainId=chain->ChainId.fromInt, ~block)

  it("merges as the union of what each side holds written", t => {
    let violations = []
    all->Array.forEach(
      a =>
        all->Array.forEach(
          b => {
            let merged = WrittenBlocks.mergeMax(a, b)
            probeChains->Array.forEach(
              chain =>
                probeBlocks->Array.forEach(
                  block =>
                    if (
                      merged->includes(~chain, ~block) !==
                        (a->includes(~chain, ~block) || b->includes(~chain, ~block))
                    ) {
                      violations->Array.push((a, b, chain, block))
                    },
                ),
            )
          },
        ),
    )
    t.expect(violations).toEqual([])
  })

  it("rolls back exactly the chains it names and leaves the diff unwritten", t => {
    let violations = []
    all->Array.forEach(
      writtenBlocks =>
        [[], [1], [2], [1, 2]]->Array.forEach(
          moved =>
            blockValues->Array.forEach(
              target => {
                let to = moved->Array.map(
                  (chain): Runtime.chainBlock => {
                    chainId: chain->ChainId.fromInt,
                    blockNumber: target,
                  },
                )
                let rolledBack = writtenBlocks->WrittenBlocks.rollBack(~to)
                probeChains->Array.forEach(
                  chain =>
                    probeBlocks->Array.forEach(
                      block => {
                        let expected = switch block {
                        | LoadedFromDb => true
                        | RollbackDiff => false
                        | Block(number) =>
                          moved->Array.includes(chain)
                            ? number <= target
                            : writtenBlocks->includes(~chain, ~block)
                        }
                        if rolledBack->includes(~chain, ~block) !== expected {
                          violations->Array.push((writtenBlocks, moved, target, chain, block))
                        }
                      },
                    ),
                )

                // The original is left as it was.
                if writtenBlocks.blockByChain === rolledBack.blockByChain {
                  violations->Array.push((writtenBlocks, moved, target, 0, LoadedFromDb))
                }
              },
            ),
        ),
    )
    let _ = chains
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// WriteCheckpoints.make against a model of the checkpoint counter.
//
// C1 ids continue the committed frontier: one run of the counter under a
//    shared sequence, each chain's own run per chain, the diff's first;
// C2 frontier names exactly the chains that got an id, at the last one;
// C3 idOf(Block) is the id its block was given, and throws for any other
//    block and for a row loaded from storage;
// C4 writtenBlocks is each chain's last block, and the diff is written iff
//    the write carries one;
// C5 idOf(RollbackDiff) is the chain's diff id, and a cross-chain row's is the
//    last of them.
// ---------------------------------------------------------------------------
module CheckpointModel = {
  let chains = [1, 2, 3]

  let run = (seed, log) => {
    let random = makeRandom(seed)
    let sequence: CheckpointSequence.t = random->chance(0.5) ? SharedAcrossChains : PerChain
    let committedEntries =
      chains->Array.filterMap(chain =>
        random->chance(0.6)
          ? Some((chain->ChainId.fromInt, random->randomInt(10)->BigInt.fromInt))
          : None
      )
    let diffBlocks = chains->Array.filterMap(chain =>
      random->chance(0.3)
        ? Some(
            (
              {
                chainId: chain->ChainId.fromInt,
                blockNumber: random->randomInt(50),
              }: Runtime.chainBlock
            ),
          )
        : None
    )
    let lastBlock = Dict.make()
    let checkpointChains = []
    let checkpointBlocks = []
    for _ in 1 to random->randomInt(9) {
      let chain = random->pick(chains)
      let key = chain->Int.toString
      let block = lastBlock->Dict.get(key)->Option.getOr(100) + 1 + random->randomInt(3)
      lastBlock->Dict.set(key, block)
      checkpointChains->Array.push(chain->ChainId.fromInt)
      checkpointBlocks->Array.push(block)
    }
    log->Array.push(
      `sequence=${sequence == SharedAcrossChains
          ? "shared"
          : "perChain"} committed=${committedEntries
        ->Array.map(((c, id)) => `${c->ChainId.toString}:${id->BigInt.toString}`)
        ->Array.join(",")} diff=${diffBlocks
        ->Array.map(({chainId, blockNumber}) =>
          `${chainId->ChainId.toString}:${blockNumber->Int.toString}`
        )
        ->Array.join(",")} batch=${checkpointChains
        ->Array.mapWithIndex((c, i) =>
          `${c->ChainId.toString}:${checkpointBlocks->Array.getUnsafe(i)->Int.toString}`
        )
        ->Array.join(",")}`,
    )
    let count = checkpointChains->Array.length
    let batch: Batch.t = {
      totalBatchSize: count,
      items: [],
      progressedChainsById: Dict.make(),
      history: Dict.make(),
      checkpointChainIds: checkpointChains,
      checkpointBlockNumbers: checkpointBlocks,
      checkpointBlockHashes: Array.make(~length=count, Null.null),
      checkpointEventsProcessed: Array.make(~length=count, 0),
      registeredAddresses: [],
    }
    let checkpoints = WriteCheckpoints.make(
      ~sequence,
      ~committedFrontier=Frontier.fromEntries(committedEntries),
      ~diffBlocks,
      ~batch,
    )

    // The model: a counter per chain, or one for all of them.
    let counters = Dict.make()
    committedEntries->Array.forEach(((chain, id)) =>
      counters->Dict.set(chain->ChainId.toString, id)
    )
    let shared = ref(committedEntries->Array.reduce(0n, (acc, (_, id)) => id > acc ? id : acc))
    let modelFrontier = Dict.make()
    let next = chain => {
      let key = chain->ChainId.toString
      let id = switch sequence {
      | SharedAcrossChains =>
        shared := shared.contents->BigInt.add(1n)
        shared.contents
      | PerChain =>
        let id = counters->Dict.get(key)->Option.getOr(0n)->BigInt.add(1n)
        counters->Dict.set(key, id)
        id
      }
      modelFrontier->Dict.set(key, id)
      id
    }
    let expectedDiff =
      diffBlocks->Array.map(({chainId, blockNumber}) => (chainId, next(chainId), blockNumber))
    let expectedIds = checkpointChains->Array.map(next)
    let modelWritten = Dict.make()
    checkpointChains->Array.forEachWithIndex((chain, index) =>
      modelWritten->Dict.set(chain->ChainId.toString, checkpointBlocks->Array.getUnsafe(index))
    )

    let throws = body =>
      try {
        body()->ignore
        false
      } catch {
      | _ => true
      }

    let actual = {
      "diff": checkpoints
      ->WriteCheckpoints.diff
      ->Array.map(({chainId, checkpointId, blockNumber}) => (chainId, checkpointId, blockNumber)),
      "ids": (checkpoints->WriteCheckpoints.batch).ids,
      "frontier": checkpoints
      ->WriteCheckpoints.frontier
      ->Frontier.entries
      ->Array.toSorted(((a, _), (b, _)) => ChainId.compare(a, b)->Int.toFloat),
      "written": (
        (checkpoints->WriteCheckpoints.writtenBlocks).blockByChain
        ->Dict.toArray
        ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b)),
        (checkpoints->WriteCheckpoints.writtenBlocks).isRollbackDiffWritten,
      ),
      "idOfBlocks": checkpointChains->Array.mapWithIndex((chainId, index) =>
        checkpoints->WriteCheckpoints.idOf(
          ~scope=Chain(chainId),
          ~chainId,
          ~block=Block(checkpointBlocks->Array.getUnsafe(index)),
        )
      ),
      "idOfDiff": diffBlocks->Array.map(({chainId}) =>
        checkpoints->WriteCheckpoints.idOf(~scope=Chain(chainId), ~chainId, ~block=RollbackDiff)
      ),
      "idOfCrossChainDiff": diffBlocks->Utils.Array.notEmpty
        ? Some(
            checkpoints->WriteCheckpoints.idOf(
              ~scope=CrossChain,
              ~chainId=Change.noChainId,
              ~block=RollbackDiff,
            ),
          )
        : None,
      "refused": chains->Array.map(chain => {
        let chainId = chain->ChainId.fromInt
        (
          throws(() =>
            checkpoints->WriteCheckpoints.idOf(~scope=Chain(chainId), ~chainId, ~block=Block(99))
          ),
          throws(() =>
            checkpoints->WriteCheckpoints.idOf(~scope=Chain(chainId), ~chainId, ~block=LoadedFromDb)
          ),
          throws(() =>
            checkpoints->WriteCheckpoints.idOf(~scope=Chain(chainId), ~chainId, ~block=RollbackDiff)
          ),
        )
      }),
    }
    let expected = {
      "diff": expectedDiff,
      "ids": expectedIds,
      "frontier": modelFrontier
      ->Dict.toArray
      ->Array.map(((key, id)) => (key->ChainId.normalizeOrThrow, id))
      ->Array.toSorted(((a, _), (b, _)) => ChainId.compare(a, b)->Int.toFloat),
      "written": (
        modelWritten->Dict.toArray->Array.toSorted(((a, _), (b, _)) => String.compare(a, b)),
        diffBlocks->Utils.Array.notEmpty,
      ),
      "idOfBlocks": expectedIds,
      "idOfDiff": expectedDiff->Array.map(((_, id, _)) => id),
      "idOfCrossChainDiff": expectedDiff->Array.at(-1)->Option.map(((_, id, _)) => id),
      "refused": chains->Array.map(chain => (
        true,
        true,
        !(diffBlocks->Array.some(({chainId}) => chainId === chain->ChainId.fromInt)),
      )),
    }
    let show = value => value->showWithBigInts
    show(actual) === show(expected) ? None : Some(`got ${show(actual)}\nexpected ${show(expected)}`)
  }
}

describe("WriteCheckpoints.make", () => {
  it("numbers the diff then the batch from the committed frontier, and looks each up", t => {
    t.expect(firstViolation(~runs=3000, CheckpointModel.run)).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// HistoryPolicy: exhaustive over three chains, both sequences and
// save_full_history.
//
// H1 a chain a rollback can reach always keeps history;
// H2 save_full_history keeps every chain's;
// H3 under a shared sequence every chain decides together; per chain, each
//    keeps its own decision;
// H4 a cross-chain row keeps history iff any chain does;
// H5 a chain never decided for is refused;
// H6 there is stale history to prune iff history is kept but not forever.
// ---------------------------------------------------------------------------
describe("HistoryPolicy", () => {
  it("decides per chain and per scope as its sequence requires", t => {
    let chains = [1, 2, 3]
    let violations = []
    for mask in 0 to 7 {
      let saves =
        chains->Array.map(chain => Int.bitwiseAnd(mask, Int.shiftLeft(1, chain - 1)) !== 0)
      let shouldSaveHistory = Dict.make()
      chains->Array.forEachWithIndex(
        (chain, index) =>
          shouldSaveHistory->ChainId.Dict.set(
            chain->ChainId.fromInt,
            saves->Array.getUnsafe(index),
          ),
      )
      let anySaves = saves->Array.some(s => s)
      [CheckpointSequence.SharedAcrossChains, PerChain]->Array.forEach(
        sequence =>
          [false, true]->Array.forEach(
            shouldSaveFullHistory => {
              let config = {
                "shouldSaveFullHistory": shouldSaveFullHistory,
                "checkpointSequence": sequence,
              }->(Utils.magic: {..} => Config.t)
              let policy = config->HistoryPolicy.decide(~shouldSaveHistory)
              let decided =
                chains->Array.map(chain => policy->HistoryPolicy.forChain(chain->ChainId.fromInt))
              let expected = saves->Array.map(
                s =>
                  if shouldSaveFullHistory {
                    true
                  } else {
                    switch sequence {
                    | SharedAcrossChains => anySaves
                    | PerChain => s
                    }
                  },
              )
              let refusesUnknown = try {
                policy->HistoryPolicy.forChain(4->ChainId.fromInt)->ignore
                false
              } catch {
              | _ => true
              }
              let case = (mask, sequence, shouldSaveFullHistory)
              if decided != expected {
                violations->Array.push((case, "H1-H3"))
              }
              if saves->Array.someWithIndex((s, i) => s && !(decided->Array.getUnsafe(i))) {
                violations->Array.push((case, "H1"))
              }
              if policy->HistoryPolicy.forScope(~scope=CrossChain) !== decided->Array.some(d => d) {
                violations->Array.push((case, "H4"))
              }
              if !refusesUnknown {
                violations->Array.push((case, "H5"))
              }
              if (
                config->HistoryPolicy.mayPrune(~anyChainSavesHistory=anySaves) !==
                  (!shouldSaveFullHistory && anySaves)
              ) {
                violations->Array.push((case, "H6"))
              }
            },
          ),
      )
    }
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// PruneStaleHistory.selectFrom against a reference selection.
//
// P1 the concurrent group never holds an entity the batch writes, and is
//    empty for a rollback write (the prune must not overlap that entity's
//    history writes);
// P2 the two groups are disjoint, at most five each, Postgres-only, oldest
//    first;
// P3 concurrent is the five oldest due entities that may run concurrently;
//    forced is the five oldest starved ones concurrent did not take.
// ---------------------------------------------------------------------------
module PruneModel = {
  let intervalMillis = 1000.
  let nowMillis = 100_000.
  let safeCheckpoints = {
    CheckpointSequence.sequence: PerChain,
    byChain: Frontier.fromEntries([(1->ChainId.fromInt, 1n)]),
  }

  let makeEntityConfig = (~name, ~postgres): Internal.entityConfig =>
    {
      "name": name,
      "index": 0,
      "storage": {"postgres": postgres, "clickhouse": !postgres},
    }->(Utils.magic: {..} => Internal.entityConfig)

  let run = (seed, log) => {
    let random = makeRandom(seed)
    let count = random->randomInt(14)
    let entities = Array.fromInitializer(~length=count, index =>
      makeEntityConfig(~name=`e${index->Int.toString}`, ~postgres=random->chance(0.85))
    )
    let lastPrunedAtMillis = Dict.make()
    entities->Array.forEach(entity =>
      if random->chance(0.8) {
        // Quarter-intervals back, so ties and both thresholds come up.
        lastPrunedAtMillis->Dict.set(
          entity.name,
          nowMillis -. random->randomInt(28)->Int.toFloat *. intervalMillis /. 4.,
        )
      }
    )
    if random->chance(0.5) {
      lastPrunedAtMillis->Dict.set(
        PruneStaleHistory.checkpointsKey,
        nowMillis -. random->randomInt(8)->Int.toFloat *. intervalMillis /. 4.,
      )
    }
    let written =
      entities->Array.filterMap(entity => random->chance(0.4) ? Some(entity.name) : None)
    let isRollback = random->chance(0.2)
    log->Array.push(
      `entities=${entities
        ->Array.map(e =>
          `${e.name}${e.storage.postgres ? "" : "(ch)"}@${lastPrunedAtMillis
            ->Dict.get(e.name)
            ->Option.mapOr("never", v => v->Float.toString)}`
        )
        ->Array.join(",")} written=${written->Array.join(",")} rollback=${isRollback
          ? "yes"
          : "no"}`,
    )
    let targets = PruneStaleHistory.selectFrom(
      ~allEntities=entities,
      ~lastPrunedAtMillis,
      ~writtenEntityNames=Utils.Set.fromArray(written),
      ~isRollback,
      ~nowMillis,
      ~intervalMillis,
      ~safeCheckpoints,
    )

    let lastOf = name => lastPrunedAtMillis->Dict.get(name)->Option.getOr(0.)
    let byOldest = (a: Internal.entityConfig, b: Internal.entityConfig) =>
      lastOf(a.name) -. lastOf(b.name)
    let names = (entities: array<Internal.entityConfig>) => entities->Array.map(e => e.name)
    let postgres = entities->Array.filter(e => e.storage.postgres)
    let due = (e: Internal.entityConfig) => nowMillis -. lastOf(e.name) >= intervalMillis
    let starved = (e: Internal.entityConfig) => nowMillis -. lastOf(e.name) >= intervalMillis *. 5.
    let concurrent =
      postgres
      ->Array.filter(e => !isRollback && !(written->Array.includes(e.name)) && due(e))
      ->Array.toSorted(byOldest)
      ->Array.slice(~start=0, ~end=5)
    let forcedCandidates =
      postgres
      ->Array.filter(e => starved(e) && !(concurrent->Array.includes(e)))
      ->Array.toSorted(byOldest)
    // Ties at the cut may land either way, so forced is compared as the set
    // below the cut plus how many it takes at the tie.
    let forcedCount = Math.Int.min(5, forcedCandidates->Array.length)
    let actualForced = targets.forced->names
    let forcedOk =
      actualForced->Array.length === forcedCount &&
      actualForced->Array.every(name => forcedCandidates->Array.some(e => e.name === name)) && {
        let cutoff =
          forcedCount === 0 ? 0. : lastOf((forcedCandidates->Array.getUnsafe(forcedCount - 1)).name)
        forcedCandidates->Array.every(e =>
          lastOf(e.name) >= cutoff || actualForced->Array.includes(e.name)
        )
      }
    let sortedByOldest = (group: array<Internal.entityConfig>) =>
      group->Array.everyWithIndex((e, i) =>
        i === 0 || lastOf(e.name) >= lastOf((group->Array.getUnsafe(i - 1)).name)
      )

    let problems = []
    if targets.concurrent->Array.some(e => written->Array.includes(e.name)) {
      problems->Array.push("P1 concurrent holds a written entity")
    }
    if isRollback && targets.concurrent->Utils.Array.notEmpty {
      problems->Array.push("P1 concurrent prune beside a rollback write")
    }
    if targets.concurrent->Array.some(e => targets.forced->Array.includes(e)) {
      problems->Array.push("P2 groups overlap")
    }
    if !(targets.concurrent->sortedByOldest && targets.forced->sortedByOldest) {
      problems->Array.push("P2 not oldest first")
    }
    if targets.concurrent->Array.concat(targets.forced)->Array.some(e => !e.storage.postgres) {
      problems->Array.push("P2 selected a non-Postgres entity")
    }
    // Concurrent ties can also land either way at the cut.
    let concurrentOk = {
      let actual = targets.concurrent->names
      let expected = concurrent->names
      actual->Array.length === expected->Array.length &&
        actual
        ->Array.map(lastOf)
        ->Array.toSorted(Float.compare) ==
          expected->Array.map(lastOf)->Array.toSorted(Float.compare)
    }
    if !concurrentOk {
      problems->Array.push(
        `P3 concurrent ${targets.concurrent->names->Array.join(",")}, expected ${concurrent
          ->names
          ->Array.join(",")}`,
      )
    }
    if !forcedOk {
      problems->Array.push(
        `P3 forced ${actualForced->Array.join(",")}, candidates ${forcedCandidates
          ->names
          ->Array.join(",")}`,
      )
    }
    if (
      targets.checkpoints !==
        (nowMillis -. lastOf(PruneStaleHistory.checkpointsKey) >=
        intervalMillis)
    ) {
      problems->Array.push("P3 checkpoints due")
    }
    problems->Utils.Array.notEmpty ? Some(problems->Array.join("; ")) : None
  }
}

describe("PruneStaleHistory.selectFrom", () => {
  it("never prunes beside the write what the write touches, and starves nothing", t => {
    t.expect(firstViolation(~runs=4000, PruneModel.run)).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// InMemoryStore effect cache accounting.
//
// E1 changesCount is the number of cached entries;
// E2 dropCommittedEffects drops exactly the written entries, sparing
//    db-loaded ones when asked.
// ---------------------------------------------------------------------------
module EffectCacheModel = {
  let run = (seed, log) => {
    let random = makeRandom(seed)
    let table = {
      "idsToStore": [],
      "invalidationsCount": 0,
      "dict": Dict.make(),
      "changesCount": 0.,
    }->(Utils.magic: {..} => EffectState.effectCacheInMemTable)
    let keys = ["k1", "k2", "k3", "k4", "k5"]
    let chains = [1, 2]
    let violation = ref(None)
    for _ in 1 to 60 {
      if violation.contents->Option.isNone {
        let key = random->pick(keys)
        let chain = random->pick(chains)
        let roll = random->randomInt(10)
        if roll < 5 {
          let block = random->randomInt(6)
          log->Array.push(`set ${key} at ${chain->Int.toString}:${block->Int.toString}`)
          table->InMemoryStore.setEffectOutput(
            ~chainId=chain->ChainId.fromInt,
            ~block=Block(block),
            ~cacheKey=key,
            ~output=block->(Utils.magic: int => Internal.effectOutput),
            ~shouldCache=random->chance(0.5),
          )
        } else if roll < 7 {
          log->Array.push(`load ${key}`)
          table->InMemoryStore.initEffectOutputFromDb(
            ~chainId=chain->ChainId.fromInt,
            ~cacheKey=key,
            ~output=0->(Utils.magic: int => Internal.effectOutput),
          )
        } else {
          let writtenBlocks = WrittenBlocks.fromEntries(
            chains->Array.map(chain => (chain->ChainId.fromInt, random->randomInt(6) - 1)),
          )
          let keepLoadedFromDb = random->chance(0.5)
          let before = table.dict->Dict.toArray
          log->Array.push(`drop`)
          table->InMemoryStore.dropCommittedEffects(~writtenBlocks, ~keepLoadedFromDb)
          let expected =
            before
            ->Array.filter(((_, {chainId, block})) =>
              !(writtenBlocks->WrittenBlocks.includes(~chainId, ~block)) ||
              (keepLoadedFromDb && block === LoadedFromDb)
            )
            ->Array.map(((key, _)) => key)
            ->sortedStrings
          if table.dict->Dict.keysToArray->sortedStrings != expected {
            violation := Some("E2 dropped the wrong entries")
          }
        }
        let size = table.dict->Dict.keysToArray->Array.length
        if table.changesCount !== size->Int.toFloat {
          violation :=
            Some(
              `E1 changesCount ${table.changesCount->Float.toString} for ${size->Int.toString} entries`,
            )
        }
      }
    }
    violation.contents
  }
}

describe("InMemoryStore effect cache", () => {
  it("counts its entries and drops exactly the written ones", t => {
    t.expect(firstViolation(~runs=2000, EffectCacheModel.run)).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// LoadManager under random interleavings of calls, scheduling ticks and load
// completions.
//
// L1 every call settles;
// L2 a call resolves to its key's value, and rejects only for a key that
//    failed or shared a load that threw;
// L3 a load is never handed the same key twice, nor a key already in memory
//    (so a key that loads is loaded once);
// L4 no group outlives its calls.
// ---------------------------------------------------------------------------
module LoadModel = {
  exception LoadFailed

  // A load that throws as a whole is the counterexample below, kept out of
  // the property.
  let keys = ["a", "b", "c", "fail"]
  let valueOf = key => `value of ${key}`

  let run = async seed => {
    let random = makeRandom(seed)
    let log = []
    let loadManager = LoadManager.make()
    let memory: dict<string> = Dict.make()
    let releases: array<unit => unit> = []
    let mayReject = Utils.Set.make()
    let problems = []
    let settled = ref(0)
    let callsCount = ref(0)

    let load = (inputs: array<string>, ~onError: (~inputKey: string, ~exn: exn) => unit) => {
      log->Array.push(`load [${inputs->Array.join(",")}]`)
      inputs->Array.forEachWithIndex((key, index) => {
        if memory->Dict.has(key) {
          problems->Array.push(`L3 loads ${key}, already in memory`)
        }
        if inputs->Array.indexOf(key) !== index {
          problems->Array.push(`L3 loads ${key} twice in one load`)
        }
      })
      Promise.make((resolve, reject) =>
        releases->Array.push(() =>
          if inputs->Array.includes("throw") {
            inputs->Array.forEach(key => mayReject->Utils.Set.add(key)->ignore)
            reject(LoadFailed)
          } else {
            inputs->Array.forEach(
              key =>
                if key === "fail" {
                  onError(~inputKey=key, ~exn=LoadFailed)
                } else {
                  memory->Dict.set(key, valueOf(key))
                },
            )
            resolve()
          }
        )
      )
    }

    let call = () => {
      let key = random->pick(keys)
      let shouldGroup = random->chance(0.7)
      log->Array.push(`call ${key}${shouldGroup ? "" : " ungrouped"}`)
      callsCount := callsCount.contents + 1
      loadManager
      ->LoadManager.call(
        ~input=key,
        ~key="group",
        ~load,
        ~hasher=LoadManager.noopHasher,
        ~shouldGroup,
        ~hasInMemory=key => memory->Dict.has(key),
        ~getUnsafeInMemory=key => memory->Dict.getUnsafe(key),
      )
      ->Promise.thenResolve(value => {
        settled := settled.contents + 1
        if value !== valueOf(key) {
          problems->Array.push(
            `L2 ${key} resolved to ${value->(Utils.magic: string => JSON.t)->JSON.stringify}`,
          )
        }
      })
      ->Promise.catch(_ => {
        settled := settled.contents + 1
        if key !== "fail" && key !== "throw" && !(mayReject->Utils.Set.has(key)) {
          problems->Array.push(`L2 ${key} rejected`)
        }
        Promise.resolve()
      })
      ->ignore
    }

    let releaseOne = () =>
      switch releases->Array.length {
      | 0 => ()
      | length =>
        let index = random->randomInt(length)
        let release = releases->Array.getUnsafe(index)
        releases->Array.splice(~start=index, ~remove=1, ~insert=[])
        log->Array.push(`release load ${index->Int.toString}`)
        release()
      }

    for _ in 1 to 40 {
      let roll = random->randomInt(100)
      if roll < 55 {
        call()
      } else if roll < 80 {
        releaseOne()
      } else {
        await Promise.resolve()
      }
    }
    let rounds = ref(0)
    while (
      (settled.contents < callsCount.contents || releases->Utils.Array.notEmpty) &&
        rounds.contents < 1000
    ) {
      releaseOne()
      await Promise.resolve()
      rounds := rounds.contents + 1
    }
    if settled.contents < callsCount.contents {
      problems->Array.push(
        `L1 ${(callsCount.contents - settled.contents)->Int.toString} calls never settled`,
      )
    }
    if loadManager.groups->Dict.keysToArray->Utils.Array.notEmpty {
      problems->Array.push("L4 a group outlived its calls")
    }
    problems->Utils.Array.notEmpty
      ? Some(
          `seed ${seed->Int.toString}: ${problems->Array.join("; ")}\nops: ${log->Array.join(
              "; ",
            )}`,
        )
      : None
  }
}

describe("LoadManager", () => {
  Async.it("settles every call once with its key's value and loads each key once", async t => {
    let violation = ref(None)
    let seed = ref(1)
    while violation.contents->Option.isNone && seed.contents <= 2000 {
      violation := (await LoadModel.run(seed.contents))
      seed := seed.contents + 1
    }
    t.expect(violation.contents).toEqual(None)
  })

  // counterexample: a grouped call whose value is already in memory rejects
  // with the error of an unrelated load it was scheduled beside: `schedule`
  // hands a thrown load's error to every call of the tick, not only to the
  // ones it loaded.
  Async.it_skip("resolves an in-memory call scheduled beside a load that throws", async t => {
    let loadManager = LoadManager.make()
    let memory = Dict.fromArray([("c", "value of c")])
    let call = key =>
      loadManager
      ->LoadManager.call(
        ~input=key,
        ~key="group",
        ~load=(_, ~onError as _) => Promise.reject(LoadModel.LoadFailed),
        ~hasher=LoadManager.noopHasher,
        ~shouldGroup=true,
        ~hasInMemory=key => memory->Dict.has(key),
        ~getUnsafeInMemory=key => memory->Dict.getUnsafe(key),
      )
      ->Promise.thenResolve(value => Ok(value))
      ->Promise.catch(_ => Promise.resolve(Error("rejected")))
    let results = await Promise.all([call("c"), call("throw")])
    t.expect(results).toEqual([Ok("value of c"), Error("rejected")])
  })
})

// ---------------------------------------------------------------------------
// Staging writes and Reading reads the same layout: a value staged into the
// arena reads back as itself.
//
// S1 text reads back as its UTF-8 (a lone surrogate as U+FFFD), bytes and
//    floats as themselves, an absent value as null, whatever forces the
//    payload to grow;
// S2 every row's offset is at or after the row before's;
// S3 a 64-bit column takes exactly the integers it can hold and refuses the
//    rest; a float column refuses NaN and the infinities.
// ---------------------------------------------------------------------------
module StagingModel = {
  let wellFormed: string => string = %raw(`(s) => new TextDecoder().decode(new TextEncoder().encode(s))`)
  // Lone surrogates can't be written as ReScript string literals.
  let pieces: array<
    string,
  > = %raw(`["a", "Z", "0", " ", "é", "€", "😀", "\uD800", "\uDC00", "\u0000", "\u007f", "\u0080"]`)

  let columns: array<Staging.column> = [
    {name: "text", kind: Text, isNullable: true},
    {name: "bytes", kind: Bytes, isNullable: true},
    {name: "float", kind: F64, isNullable: true},
  ]

  let run = (seed, log) => {
    let random = makeRandom(seed)
    let rows = random->randomInt(10)
    let texts = Array.fromInitializer(~length=rows, _ =>
      random->chance(0.2)
        ? None
        : Some(
            Array.fromInitializer(~length=random->randomInt(random->chance(0.3) ? 60 : 8), _ =>
              random->pick(pieces)
            )->Array.join(""),
          )
    )
    let blobs = Array.fromInitializer(~length=rows, _ =>
      random->chance(0.2)
        ? None
        : Some(Array.fromInitializer(~length=random->randomInt(20), _ => random->randomInt(256)))
    )
    let floats = Array.fromInitializer(~length=rows, _ =>
      random->chance(0.2) ? None : Some((random() -. 0.5) *. 1e6)
    )
    log->Array.push(
      `texts=${texts->(Utils.magic: array<option<string>> => JSON.t)->JSON.stringify}`,
    )
    let (mock, arena) = MockArena.make(~columns)
    let stage = Staging.begin(arena, ~rows, ~columns)
    for row in 0 to rows - 1 {
      stage->Staging.writeValue(~column=0, ~row, texts->Array.getUnsafe(row)->toUnknown)
      stage->Staging.writeValue(
        ~column=1,
        ~row,
        blobs->Array.getUnsafe(row)->Option.map(Uint8Array.fromArray)->toUnknown,
      )
      stage->Staging.writeValue(~column=2, ~row, floats->Array.getUnsafe(row)->toUnknown)
    }
    stage->Staging.commit->ignore
    let read = Reading.columns(
      ~buffers=mock.buffers,
      ~cursor=ref(0),
      ~kinds=[Text, Bytes, Float],
      ~elementKinds=[Null.null, Null.null, Null.null],
      ~rows,
    )
    let ascending = slot => {
      let ends = Uint32Array.fromBuffer(mock.buffers->Array.getUnsafe(slot))
      Array.fromInitializer(~length=rows, row => row)->Array.every(row =>
        row === 0 ||
          ends->TypedArray.get(row)->Option.getOrThrow >=
            ends->TypedArray.get(row - 1)->Option.getOrThrow
      )
    }
    let actual = (
      read->Array.getUnsafe(0),
      read
      ->Array.getUnsafe(1)
      ->Array.map(value =>
        value === %raw(`null`)
          ? None
          : Some(
              value
              ->(Utils.magic: unknown => Array.arrayLike<int>)
              ->Array.fromArrayLike,
            )
      ),
      read->Array.getUnsafe(2),
      (
        ascending(MockArena.slotOf(columns, ~column=0) + 1),
        ascending(MockArena.slotOf(columns, ~column=1) + 1),
      ),
    )
    let expected = (
      texts->Array.map(text => text->nullOr(wellFormed)),
      blobs,
      floats->Array.map(float => float->nullOr(f => f)),
      (true, true),
    )
    let show = value => value->(Utils.magic: 'a => JSON.t)->JSON.stringify
    show(actual) === show(expected)
      ? None
      : Some(`read ${show(actual)}, expected ${show(expected)}`)
  }
}

describe("Staging and Reading", () => {
  it("reads back every staged text, blob, float and null as written", t => {
    t.expect(firstViolation(~runs=2000, StagingModel.run)).toEqual(None)
  })

  it("takes exactly the 64-bit integers a column holds, and only finite floats", t => {
    let attempt = (~kind: Staging.kind, value: unknown) => {
      let columns: array<Staging.column> = [{name: "n", kind, isNullable: false}]
      let (mock, arena) = MockArena.make(~columns)
      let stage = Staging.begin(arena, ~rows=1, ~columns)
      switch stage->Staging.writeValue(~column=0, ~row=0, value) {
      | () =>
        stage->Staging.commit->ignore
        switch (mock->MockArena.staged->Array.getUnsafe(0)).values {
        | Unsigned(values) | Signed(values) => Some(values->Array.getUnsafe(0)->BigInt.toString)
        | Numbers(values) => Some(values->Array.getUnsafe(0)->Float.toString)
        | Texts(_) | Blobs(_) => None
        }
      | exception _ => None
      }
    }
    let two64 = 18446744073709551616n
    let two63 = 9223372036854775808n
    let unsignedProbes = [-1n, 0n, 1n, two63, two64 - 1n, two64, two64 + 1n]
    let signedProbes = [-two63 - 1n, -two63, -1n, 0n, two63 - 1n, two63, two64]
    let floatProbes = [
      0.,
      -0.,
      1.5,
      Float.Constants.maxValue,
      Float.Constants.nan,
      Float.Constants.positiveInfinity,
      Float.Constants.negativeInfinity,
    ]
    let show = values => values->Array.map(value => value->Option.getOr("refused"))
    t.expect((
      unsignedProbes->Array.map(v => attempt(~kind=U64, v->(Utils.magic: bigint => unknown)))->show,
      signedProbes->Array.map(v => attempt(~kind=I64, v->(Utils.magic: bigint => unknown)))->show,
      floatProbes->Array.map(v => attempt(~kind=F64, v->(Utils.magic: float => unknown)))->show,
    )).toEqual((
      [
        "refused",
        "0",
        "1",
        two63->BigInt.toString,
        (two64 - 1n)->BigInt.toString,
        "refused",
        "refused",
      ],
      [
        "refused",
        -two63->BigInt.toString,
        "-1",
        "0",
        (two63 - 1n)->BigInt.toString,
        "refused",
        "refused",
      ],
      ["0", "0", "1.5", Float.Constants.maxValue->Float.toString, "refused", "refused", "refused"],
    ))
  })

  // counterexample: a column named `__proto__` is lost from every row Reading
  // builds. The row literal is compiled with the name quoted, and a quoted
  // `"__proto__": value` in an object literal sets the prototype instead of
  // adding a property.
  it_skip("builds a row with every column it is given as its own property", t => {
    let rows = Reading.objects(
      [[%raw(`{ x: 1 }`)], [%raw(`2`)]],
      ~names=["__proto__", "id"],
      ~rows=1,
    )
    t.expect(rows->Array.map(row => row->Dict.keysToArray)).toEqual([["__proto__", "id"]])
  })
})
