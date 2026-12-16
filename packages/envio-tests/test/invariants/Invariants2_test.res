// Implicit invariants of the rest of the ReScript runtime (utils, storage/db,
// chainBuffer, the rate limit and the throttler), each checked against a plain
// model: exhaustively where the domain is small, otherwise over seeded random
// inputs. A failure names the seed, so a run replays with the same inputs.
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

// JSON text of a value that may hold bigints or undefined.
let show: 'a => string = %raw(`(value) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() + "n" : v === undefined ? "<undefined>" : v))`)

// The first seed in 1..runs whose run reports a violation.
let firstViolation = (~runs, run: int => option<string>) => {
  let violation = ref(None)
  let seed = ref(1)
  while violation.contents->Option.isNone && seed.contents <= runs {
    switch run(seed.contents) {
    | Some(message) => violation := Some(`seed ${seed.contents->Int.toString}: ${message}`)
    | None => ()
    }
    seed := seed.contents + 1
  }
  violation.contents
}

// Every pair of a domain, collecting the ones `check` reports.
let pairViolations = (items: array<'a>, check: ('a, 'a) => option<string>) => {
  let found = []
  items->Array.forEach(a =>
    items->Array.forEach(b =>
      switch check(a, b) {
      | Some(message) => found->Array.push(message)->ignore
      | None => ()
      }
    )
  )
  found
}

// Every array of length 0..maxLength over `items`.
let arraysUpTo = (items: array<'a>, ~maxLength) => {
  let all = [[]]
  let frontier = ref([[]])
  for _ in 1 to maxLength {
    let next = []
    frontier.contents->Array.forEach(prefix =>
      items->Array.forEach(item => next->Array.push(prefix->Array.concat([item]))->ignore)
    )
    next->Array.forEach(array => all->Array.push(array)->ignore)
    frontier := next
  }
  all
}

let flushImmediates = async count =>
  for _ in 1 to count {
    await Promise.make((resolve, _) => NodeJs.setImmediate(() => resolve()))
  }

// ---------------------------------------------------------------------------
// A clock whose time moves only when a timer fires or the test moves it, as a
// virtual clock's does: a timer moves the time to exactly its due time, then
// runs, on a later turn of the event loop. Time is fractional, as
// `performance.now()` is. A loop that keeps reading the time while waiting for
// it to move would never end on such a clock, so past `readLimit` reads in a
// row with no timer firing the time jumps a second and the jump is counted:
// a jump means the code spun on the clock instead of waiting on a timer.
// ---------------------------------------------------------------------------
module StepClock = {
  type t = {
    mutable time: float,
    mutable readsSinceTimer: int,
    mutable jumps: int,
    armed: array<int>,
    readLimit: int,
  }

  let make = (~time=0., ~readLimit=10_000) => {
    time,
    readsSinceTimer: 0,
    jumps: 0,
    armed: [],
    readLimit,
  }

  let toClock = (state: t): Clock.t => {
    now: () => {
      state.readsSinceTimer = state.readsSinceTimer + 1
      if state.readsSinceTimer > state.readLimit {
        state.readsSinceTimer = 0
        state.jumps = state.jumps + 1
        state.time = state.time +. 1000.
      }
      state.time
    },
    setTimeout: (~label as _, callback, millis) => {
      state.armed->Array.push(millis)->ignore
      let due = state.time +. millis->Int.toFloat
      NodeJs.setImmediate(() => {
        if state.time < due {
          state.time = due
        }
        state.readsSinceTimer = 0
        callback()
      })
      %raw(`undefined`)
    },
    clearTimeout: _ => (),
    random: () => 0.5,
    native: Clock.real.native,
  }
}

// ---------------------------------------------------------------------------
// R1 an effect call queued behind its rate limit runs once the window resets,
//    after one timer and without spinning on the clock
//    (LoadLayer.executeWithRateLimit).
// ---------------------------------------------------------------------------
describe("Effect rate limit window", () => {
  let config = TestConfig.fromUserApi(
    ~schema=`
type Counter {
  id: ID!
}
`,
    `
name: rate-limit-window
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
  )

  let effectContext = () => {
    let context = {"cache": false}->(Utils.magic: {..} => Internal.effectContext)
    context->RunScope.attachEffectRun({
      caller: %raw(`undefined`),
      effectName: "test",
      sawAbort: false,
    })
    context
  }

  let makeHostState = (~clock) => {
    let hostState = HostState.make(
      ~logger=Logger.makeInMemory(),
      ~config,
      ~indexer=Indexer.inMemory(
        ~config,
        ~chains=[],
        ~addresses={chainIds: [], addresses: [], contractIds: [], registrationBlocks: []},
      ),
      ~storage=MockStorage.make([#loadOrThrow]).storage,
      ~registrations=Core.makeRegistry(config.native)->Core.compileRegistrations([]),
      ~chains=[],
      ~onError=errHandler => errHandler->ErrorHandling.toExn->throw,
      ~clock,
    )
    hostState->HostState.startRuntime
    hostState
  }

  // Runs one call at time 0, which opens the window and takes its only slot,
  // then a second at `secondCallAt`, which waits for the window to reset.
  let run = async (~secondCallAt) => {
    let state = StepClock.make()
    let hostState = makeHostState(~clock=state->StepClock.toClock)
    let loadManager = LoadManager.make()
    let calls = ref(0)
    let effect = Envio.createEffect(
      {
        name: "windowed",
        input: S.string,
        output: S.string,
        rateLimit: Enable({calls: 1, per: Milliseconds(500)}),
        cache: false,
      },
      async ({input}) => {
        calls := calls.contents + 1
        input
      },
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)
    let call = input =>
      LoadLayer.loadEffect(
        ~loadManager,
        ~effect,
        ~effectArgs={
          input: input->(Utils.magic: string => Internal.effectInput),
          makeContext: effectContext,
          cacheKey: input,
          chainId: 1337->ChainId.fromInt,
          block: Block(0),
          isPreload: false,
        },
        ~scope=Internal.CrossChain,
        ~hostState,
        ~shouldGroup=true,
      )
    let _ = await call("a")
    state.time = secondCallAt
    state.jumps = 0
    let _ = await call("b")
    {"calls": calls.contents, "timeJumps": state.jumps}
  }

  Async.it("waits one timer for the next window when the time is a whole millisecond", async t => {
    t.expect(await run(~secondCallAt=1.)).toEqual({"calls": 2, "timeJumps": 0})
  })

  // counterexample: `millisUntilReset` truncates (500 - 0.3) to 499, so the timer
  // fires at 499.3, before the window resets at 500. The queued call finds no
  // slot and re-reads the resolved `nextWindowPromise`, a microtask loop that
  // ends only when the clock passes 500 (here: a forced jump after 10000
  // reads). Reachable: `Clock.real` reads `performance.now()`, which is
  // fractional (LoadLayer.res:268, Clock.res:62).
  Async.it_skip("waits one timer for the next window when the time is fractional", async t => {
    t.expect(await run(~secondCallAt=0.3)).toEqual({"calls": 2, "timeJumps": 0})
  })
})

// ---------------------------------------------------------------------------
// Throttler, against a model of its schedule:
//
// T1 runs never overlap;
// T2 two runs start at least `intervalMillis` apart;
// T3 a run takes the latest scheduled action, and the last one scheduled runs;
// T4 one wait arms one timer.
// ---------------------------------------------------------------------------
describe("Throttler", () => {
  let intervalMillis = 100

  Async.it("never overlaps runs, spaces them by the interval and runs the last action", async t => {
    let violation = ref(None)
    let seed = ref(1)
    while violation.contents->Option.isNone && seed.contents <= 150 {
      let random = makeRandom(seed.contents)
      let state = StepClock.make()
      let clock = state->StepClock.toClock
      let throttler = Throttler.make(~intervalMillis, ~logger=Logger.makeInMemory(), ~clock)
      let running = ref(false)
      let starts = []
      let ran = []
      let scheduled = ref(-1)
      let fail = message =>
        if violation.contents->Option.isNone {
          violation := Some(`seed ${seed.contents->Int.toString}: ${message}`)
        }
      // The time moves only once every deferred start has run, so an action
      // reads the time its run was decided at.
      let settled = ref(true)
      for step in 0 to 11 {
        if settled.contents {
          state.time = state.time +. random->randomInt(140)->Int.toFloat
        }
        scheduled := step
        throttler->Throttler.schedule(
          async () => {
            if running.contents {
              fail(`action ${step->Int.toString} started while another ran`)
            }
            running := true
            starts->Array.push(state.time)->ignore
            ran->Array.push(step)->ignore
            await flushImmediates(random->randomInt(3))
            running := false
          },
        )
        settled := random->randomInt(2) === 0
        await flushImmediates(settled.contents ? 12 : random->randomInt(3))
      }
      await flushImmediates(40)
      starts->Array.forEachWithIndex(
        (start, index) =>
          if (
            index > 0 && start -. starts->Array.getUnsafe(index - 1) < intervalMillis->Int.toFloat
          ) {
            fail(`runs started ${show(starts)} closer than ${intervalMillis->Int.toString}ms`)
          },
      )
      ran->Array.forEachWithIndex(
        (step, index) =>
          if index > 0 && step <= ran->Array.getUnsafe(index - 1) {
            fail(`ran ${show(ran)}: an older action after a newer one`)
          },
      )
      if ran->Utils.Array.last !== Some(scheduled.contents) {
        fail(
          `ran ${show(ran)}, but the last action scheduled was ${scheduled.contents->Int.toString}`,
        )
      }
      if state.jumps > 0 {
        fail(`spun on the clock with armed timers ${show(state.armed)}`)
      }
      seed := seed.contents + 1
    }
    t.expect(violation.contents).toEqual(None)
  })

  // counterexample: the wait is truncated with `Int.fromFloat`, so a run
  // scheduled 0.4ms after the last one arms 99ms, wakes at 99.4ms (before the
  // interval ends) and re-arms a 0ms timer, again and again until the clock
  // passes 100. On a clock that only moves when a timer fires, that never
  // happens. Reachable: `Clock.real` is fractional (Throttler.res:50).
  Async.it_skip("arms one timer per wait when the time is fractional", async t => {
    let state = StepClock.make()
    let throttler = Throttler.make(
      ~intervalMillis,
      ~logger=Logger.makeInMemory(),
      ~clock=state->StepClock.toClock,
    )
    let runs = ref(0)
    let action = async () => runs := runs.contents + 1
    throttler->Throttler.schedule(action)
    await flushImmediates(5)
    state.time = 0.4
    throttler->Throttler.schedule(action)
    await flushImmediates(200)
    t.expect({"runs": runs.contents, "armed": state.armed, "timeJumps": state.jumps}).toEqual({
      "runs": 2,
      "armed": [99],
      "timeJumps": 0,
    })
  })
})

// ---------------------------------------------------------------------------
// H1 Utils.Hash.makeOrThrow is injective: an effect's cache key
//    (UserContext.res:106) names one input.
// ---------------------------------------------------------------------------
describe("Utils.Hash.makeOrThrow", () => {
  let atoms: array<unknown> = [
    %raw(`null`),
    %raw(`true`),
    %raw(`false`),
    %raw(`0`),
    %raw(`1`),
    %raw(`-1`),
    %raw(`""`),
    %raw(`"a"`),
    %raw(`"b"`),
  ]
  let randomValue = random => {
    let rec go = depth =>
      switch depth > 1 ? 0 : random->randomInt(3) {
      | 1 =>
        Array.make(~length=random->randomInt(3), ())
        ->Array.map(_ => go(depth + 1))
        ->(Utils.magic: array<unknown> => unknown)
      | 2 =>
        let object = Dict.make()
        for _ in 1 to random->randomInt(3) {
          object->Dict.set(random->pick(["a", "b", "c"]), go(depth + 1))
        }
        object->(Utils.magic: dict<unknown> => unknown)
      | _ => random->pick(atoms)
      }
    go(0)
  }

  it("names one value for strings without a quote", t => {
    t.expect(
      firstViolation(
        ~runs=3000,
        seed => {
          let random = makeRandom(seed)
          let a = randomValue(random)
          let b = randomValue(random)
          let sameHash = a->Utils.Hash.makeOrThrow === b->Utils.Hash.makeOrThrow
          let sameValue = a->Sql.sortedDocument === b->Sql.sortedDocument
          sameHash === sameValue
            ? None
            : Some(`${show(a)} and ${show(b)}: same hash ${sameHash ? "yes" : "no"}`)
        },
      ),
    ).toEqual(None)
  })

  // counterexample: strings and keys are not escaped, so ["a\",\"b"] and
  // ["a", "b"] both hash to ["a","b"]. Reachable: an effect whose input holds
  // a string with a double quote gets another input's cached output
  // (UserContext.res:106, the key of the effect's in-memory and stored cache).
  it_skip("tells apart a string holding a quote from two strings", t => {
    let joined = Utils.Hash.makeOrThrow(["a\",\"b"])
    let split = Utils.Hash.makeOrThrow(["a", "b"])
    t.expect(joined === split).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// EntityFilter's in-memory comparators against the order Postgres answers the
// same filter with (LoadFilter -> storage/postgres/select.rs):
//
// C1 eq, gt and lt agree with the model, and a nullish column matches nothing;
// C2 eq(a, b) exactly when the value keys agree, since an index is found by
//    key and a value is matched by eq.
// ---------------------------------------------------------------------------
describe("EntityFilter comparators", () => {
  let encodedKey = (compare: EntityFilter.valueCompare, v) =>
    v->compare.key->EntityFilter.encodeValueKey

  let checkAgainst = (compare: EntityFilter.valueCompare, values, ~model) =>
    pairViolations(values, (a, b) => {
      let order = model(a, b)
      let observed = (compare.eq(a, b), compare.gt(a, b), compare.lt(a, b))
      let expected = (order === 0, order > 0, order < 0)
      let keysAgree = compare->encodedKey(a) === compare->encodedKey(b)
      if observed != expected {
        Some(`${show(a)} vs ${show(b)}: (eq, gt, lt) = ${show(observed)}, model ${show(expected)}`)
      } else if keysAgree !== (order === 0) {
        Some(
          `${show(a)} vs ${show(b)}: keys agree ${keysAgree ? "yes" : "no"}, eq ${show(
              order === 0,
            )}`,
        )
      } else if (
        compare.eq(%raw(`null`), b) || compare.gt(%raw(`null`), b) || compare.lt(%raw(`null`), b)
      ) {
        Some(`null column matched ${show(b)}`)
      } else {
        None
      }
    })

  let numberOrder = (a: unknown, b: unknown) => {
    let a = a->(Utils.magic: unknown => float)
    let b = b->(Utils.magic: unknown => float)
    a < b ? -1 : a > b ? 1 : 0
  }

  it("orders numbers, bigints and ASCII text as Postgres does", t => {
    let numbers = [-1., 0., 1., 2.5]->(Utils.magic: array<float> => array<unknown>)
    let bigints =
      [-1n, 0n, 7n, 18446744073709551615n]->(Utils.magic: array<bigint> => array<unknown>)
    let ascii = ["", "a", "ab", "b", "B", "0", " "]->(Utils.magic: array<string> => array<unknown>)
    let bigintOrder = (a: unknown, b: unknown) => {
      let a = a->(Utils.magic: unknown => bigint)
      let b = b->(Utils.magic: unknown => bigint)
      a < b ? -1 : a > b ? 1 : 0
    }
    t.expect(
      [
        EntityFilter.native->checkAgainst(numbers, ~model=numberOrder),
        EntityFilter.native->checkAgainst(bigints, ~model=bigintOrder),
        EntityFilter.native->checkAgainst(ascii, ~model=bigintOrder),
      ]->Array.flat,
    ).toEqual([])
  })

  // Postgres compares bytea bytewise, a proper prefix first.
  let bytesOrder = (a: unknown, b: unknown) => {
    let a = a->(Utils.magic: unknown => Uint8Array.t)
    let b = b->(Utils.magic: unknown => Uint8Array.t)
    let la = a->TypedArray.length
    let lb = b->TypedArray.length
    let rec go = i =>
      if i === la || i === lb {
        la < lb ? -1 : la > lb ? 1 : 0
      } else {
        let x = a->Utils.Bytes.byteAt(i)
        let y = b->Utils.Bytes.byteAt(i)
        x < y ? -1 : x > y ? 1 : go(i + 1)
      }
    go(0)
  }

  it("orders bytes bytewise, every array of up to 3 bytes", t => {
    let values =
      [0, 1, 255]
      ->arraysUpTo(~maxLength=3)
      ->Array.map(bytes => Uint8Array.fromArray(bytes)->(Utils.magic: Uint8Array.t => unknown))
    t.expect(EntityFilter.bytes->checkAgainst(values, ~model=bytesOrder)).toEqual([])
  })

  it("orders dates by their instant", t => {
    let values =
      [0., 1., 1., 1700000000000.]->Array.map(
        millis => Date.fromTime(millis)->(Utils.magic: Date.t => unknown),
      )
    let model = (a, b) =>
      numberOrder(
        a->(Utils.magic: unknown => Date.t)->Date.getTime->(Utils.magic: float => unknown),
        b->(Utils.magic: unknown => Date.t)->Date.getTime->(Utils.magic: float => unknown),
      )
    t.expect(EntityFilter.date->checkAgainst(values, ~model)).toEqual([])
  })

  // The model reads a decimal as an exact fraction: digits over a power of 10.
  let decimalOrder = (a: unknown, b: unknown) => {
    let parse = text => {
      let (sign, rest) =
        text->String.startsWith("-") ? (-1n, text->String.slice(~start=1)) : (1n, text)
      let (mantissa, exponent) = switch rest->String.split("e") {
      | [mantissa, exponent] => (mantissa, exponent->Int.fromString->Option.getOr(0))
      | _ => (rest, 0)
      }
      let (whole, fraction) = switch mantissa->String.split(".") {
      | [whole, fraction] => (whole, fraction)
      | _ => (mantissa, "")
      }
      let digits = BigInt.fromStringOrThrow(whole ++ fraction ++ "0")
      // digits * 10^(exponent - fraction - 1)
      (sign * digits, exponent - fraction->String.length - 1)
    }
    let scale = ((digits, exponent), target) => {
      let factor = ref(1n)
      for _ in 1 to exponent - target {
        factor := factor.contents * 10n
      }
      digits * factor.contents
    }
    let a = parse(a->(Utils.magic: unknown => BigDecimal.t)->BigDecimal.toFixed)
    let b = parse(b->(Utils.magic: unknown => BigDecimal.t)->BigDecimal.toFixed)
    let target = Math.Int.min(a->Pair.second, b->Pair.second)
    let a = scale(a, target)
    let b = scale(b, target)
    a < b ? -1 : a > b ? 1 : 0
  }

  it("orders big decimals by value and keys equal values alike", t => {
    let values =
      ["0", "-0", "1", "1.0", "1.10", "1.1", "-1", "100", "1e2", "0.1", "1e-8", "1e21"]->Array.map(
        text => BigDecimal.fromStringUnsafe(text)->(Utils.magic: BigDecimal.t => unknown),
      )
    t.expect(EntityFilter.bigDecimal->checkAgainst(values, ~model=decimalOrder)).toEqual([])
  })

  it("orders lists element by element, a proper prefix first, every list of up to 3", t => {
    let values =
      [0., 1.]
      ->arraysUpTo(~maxLength=3)
      ->(Utils.magic: array<array<float>> => array<unknown>)
    let model = (a, b) => {
      let a = a->(Utils.magic: unknown => array<float>)
      let b = b->(Utils.magic: unknown => array<float>)
      let rec go = i =>
        switch (a->Array.get(i), b->Array.get(i)) {
        | (None, None) => 0
        | (None, Some(_)) => -1
        | (Some(_), None) => 1
        | (Some(x), Some(y)) => x < y ? -1 : x > y ? 1 : go(i + 1)
        }
      go(0)
    }
    t.expect(
      EntityFilter.native->EntityFilter.arrayCompare->checkAgainst(values, ~model),
    ).toEqual([])
    t.expect(
      EntityFilter.bytes
      ->EntityFilter.arrayCompare
      ->checkAgainst(
        [[], [[0]], [[0, 1]], [[0], [1]], [[1]]]->Array.map(
          list =>
            list
            ->Array.map(bytes => Uint8Array.fromArray(bytes))
            ->(Utils.magic: array<Uint8Array.t> => unknown),
        ),
        ~model=(a, b) => {
          let a = a->(Utils.magic: unknown => array<unknown>)
          let b = b->(Utils.magic: unknown => array<unknown>)
          let rec go = i =>
            switch (a->Array.get(i), b->Array.get(i)) {
            | (None, None) => 0
            | (None, Some(_)) => -1
            | (Some(_), None) => 1
            | (Some(x), Some(y)) =>
              switch bytesOrder(x, y) {
              | 0 => go(i + 1)
              | order => order
              }
            }
          go(0)
        },
      ),
    ).toEqual([])
  })

  // counterexample: JS compares strings by UTF-16 code unit, Postgres by its
  // collation. Even the C collation (`--no-locale`, test_servers.rs:67) orders
  // by code point, which puts U+1F600 (a surrogate pair, 0xD83D...) after
  // U+FFFF; JS puts it before. The `postgres:18.3` image `envio` starts
  // (docker_env.rs:21) initializes with en_US.utf8, where "B" > "a" too.
  // Reachable: a getWhere `_gt`/`_lt` on a String field matches a row in
  // memory that the same filter excludes in storage, or the reverse.
  it_skip("orders text as Postgres' C collation does", t => {
    let face = String.fromCodePoint(0x1F600)->(Utils.magic: string => unknown)
    let last = String.fromCodePoint(0xFFFF)->(Utils.magic: string => unknown)
    t.expect(EntityFilter.native.gt(face, last)).toBe(true)
  })

  // counterexample: NaN === NaN is false, so `_eq: NaN` matches no entity in
  // memory, while its key (and `_in`'s Set) treats NaN as one value and
  // Postgres' float8 holds NaN = NaN. Reachable for a Float field a handler set
  // to NaN, which the write path renders as 'NaN' (LoadFilter.res render).
  it_skip("matches NaN as Postgres' float8 does", t => {
    let nan = Float.Constants.nan->(Utils.magic: float => unknown)
    t.expect(EntityFilter.native.eq(nan, nan)).toBe(true)
  })

  // counterexample: the Json comparator's ordering is ReScript's structural
  // compare, not jsonb's: jsonb puts a longer array above a shorter one and a
  // number above a string. Reachable wherever getWhere takes `_gt`/`_lt` on a
  // Json field (EntityFilter.parseOrThrow does not refuse one).
  it_skip("orders documents as jsonb does", t => {
    let gt = (a, b) =>
      EntityFilter.json.gt(a->(Utils.magic: 'a => unknown), b->(Utils.magic: 'b => unknown))
    t.expect((gt([1, 1], [2]), gt(%raw(`2`), %raw(`"1"`)))).toEqual((true, true))
  })

  // counterexample: { a: undefined } and {} are the same document (one key,
  // "{}"), but structural `==` sees a key the other lacks. An index found by
  // the key then holds an entity eq says it does not match. Reachable only
  // for a document a handler built in memory; storage drops undefined.
  it_skip("calls documents equal exactly when their keys agree", t => {
    let withUndefined = %raw(`{a: undefined}`)
    let empty = %raw(`{}`)
    t.expect((
      EntityFilter.json.eq(withUndefined, empty),
      EntityFilter.json->encodedKey(withUndefined) === EntityFilter.json->encodedKey(empty),
    )).toEqual((true, true))
  })
})

// ---------------------------------------------------------------------------
// EntityFilter keys and merging, exhaustive over two-field filters on a small
// value domain:
//
// K1 encodeValueKey is injective on sequences: concatenated keys split one way;
// K2 two filters with one toString match the same entities (it stands in for
//    structural equality when caching an index);
// K3 merge of _eq or _in filters on one field matches what any of them matches.
// ---------------------------------------------------------------------------
describe("EntityFilter keys", () => {
  let config = TestConfig.fromUserApi(
    ~schema=`
type Item {
  id: ID!
  name: String!
  count: Int!
  tags: [String!]!
}
`,
    `
name: entity-filter-keys
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
  )
  let table = (config.userEntitiesByName->Dict.getUnsafe("Item")).table

  let names = ["", "a", "b", "ab"]->(Utils.magic: array<string> => array<unknown>)
  let counts = [0, 1, 2]->(Utils.magic: array<int> => array<unknown>)
  let tagLists =
    ["a", "b"]
    ->arraysUpTo(~maxLength=2)
    ->(Utils.magic: array<array<string>> => array<unknown>)
  let valuesOf = field =>
    switch field {
    | "name" => names
    | "count" => counts
    | _ => tagLists
    }

  let entities = []
  names->Array.forEach(name =>
    counts->Array.forEach(
      count =>
        tagLists->Array.forEach(
          tags =>
            entities
            ->Array.push(
              {"id": "x", "name": name, "count": count, "tags": tags}->(
                Utils.magic: {..} => Internal.entity
              ),
            )
            ->ignore,
        ),
    )
  )

  // Every (operator, value) one field takes: an _in of up to two values.
  let conditionsOf = field => {
    let values = field->valuesOf
    let conditions = []
    ["_eq", "_gt", "_lt", "_gte", "_lte"]->Array.forEach(operator =>
      values->Array.forEach(value => conditions->Array.push((operator, value))->ignore)
    )
    values
    ->arraysUpTo(~maxLength=2)
    ->Array.forEach(list =>
      conditions->Array.push(("_in", list->(Utils.magic: array<unknown> => unknown)))->ignore
    )
    conditions
  }

  let filterOf = (parts: array<(string, (string, unknown))>) =>
    parts
    ->Array.map(((field, (operator, value))) => (field, Dict.fromArray([(operator, value)])))
    ->Dict.fromArray
    ->EntityFilter.unsafeFromDict

  it("splits concatenated value keys one way", t => {
    let atoms: array<unknown> = [
      %raw(`null`),
      %raw(`undefined`),
      %raw(`true`),
      %raw(`false`),
      %raw(`""`),
      %raw(`"1"`),
      %raw(`"s1:"`),
      %raw(`"z"`),
      %raw(`1`),
      %raw(`11`),
      %raw(`1n`),
      %raw(`["1"]`),
    ]
    let seen = Dict.make()
    let collisions = []
    atoms
    ->arraysUpTo(~maxLength=3)
    ->Array.forEach(
      sequence => {
        let key = sequence->Array.map(EntityFilter.encodeValueKey)->Array.join("")
        let shown = show(sequence)
        switch seen->Dict.get(key) {
        | Some(other) if other !== shown => collisions->Array.push(`${other} and ${shown}`)->ignore
        | _ => seen->Dict.set(key, shown)
        }
      },
    )
    t.expect(collisions).toEqual([])
  })

  it("gives one string only to filters that match the same entities", t => {
    let fields = ["name", "count", "tags"]
    let filters = []
    fields->Array.forEach(
      field =>
        field
        ->conditionsOf
        ->Array.forEach(condition => filters->Array.push([(field, condition)])->ignore),
    )
    fields->Array.forEach(
      first =>
        fields->Array.forEach(
          second =>
            if first !== second {
              first
              ->conditionsOf
              ->Array.forEach(
                a =>
                  second
                  ->conditionsOf
                  ->Array.forEach(b => filters->Array.push([(first, a), (second, b)])->ignore),
              )
            },
        ),
    )
    let matchesByKey = Dict.make()
    let collisions = []
    filters->Array.forEach(
      parts => {
        let filter = parts->filterOf
        let matcher = filter->EntityFilter.makeMatcher(~table)
        let matches = entities->Array.map(entity => matcher(entity) ? "1" : "0")->Array.join("")
        let key = filter->EntityFilter.toString(~table)
        switch matchesByKey->Dict.get(key) {
        | Some((other, otherMatches)) if otherMatches !== matches =>
          collisions->Array.push(`${other} and ${show(parts)}`)->ignore
        | Some(_) => ()
        | None => matchesByKey->Dict.set(key, (show(parts), matches))
        }
      },
    )
    t.expect((filters->Array.length > 10000, collisions)).toEqual((true, []))
  })

  it("merges _eq and _in filters on one field into one that matches any of them", t => {
    let violations = []
    ["name", "tags"]->Array.forEach(
      field => {
        let values = field->valuesOf
        let check = (operator, batches) =>
          batches->Array.forEach(
            batch => {
              let filters = batch->Array.map(value => [(field, (operator, value))]->filterOf)
              let matchers = filters->Array.map(filter => filter->EntityFilter.makeMatcher(~table))
              let merged = filters->EntityFilter.merge
              let mergedMatchers =
                merged->Array.map(filter => filter->EntityFilter.makeMatcher(~table))
              entities->Array.forEach(
                entity => {
                  let expected = matchers->Array.some(matcher => matcher(entity))
                  let observed = mergedMatchers->Array.some(matcher => matcher(entity))
                  if (
                    expected !== observed || (batch->Array.length > 1 && merged->Array.length !== 1)
                  ) {
                    violations->Array.push(`${operator} ${show(batch)} on ${show(entity)}`)->ignore
                  }
                },
              )
            },
          )
        check("_eq", values->arraysUpTo(~maxLength=3))
        check(
          "_in",
          values
          ->arraysUpTo(~maxLength=1)
          ->(Utils.magic: array<array<unknown>> => array<unknown>)
          ->arraysUpTo(~maxLength=3),
        )
      },
    )
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// What Sql renders for Postgres:
//
// S1 render of a list of text reads back, by Postgres' array-literal rules, as
//    the same list: quotes, backslashes, braces, commas and the word NULL
//    included;
// S2 stringifyDocument is JSON a jsonb column takes (no \u0000 escape, no lone
//    surrogate escape) that reads back as the document with NULs left out and
//    lone surrogates replaced.
// ---------------------------------------------------------------------------
describe("Sql", () => {
  // Postgres' array-literal reader for the shapes render writes: quoted
  // elements with backslash escapes, unquoted NULL and nested lists.
  let parseArrayLiteral: string => unknown = %raw(`(text) => {
    let i = 0;
    const list = () => {
      if (text[i] !== "{") throw new Error("expected { at " + i);
      i++;
      const items = [];
      if (text[i] === "}") { i++; return items; }
      for (;;) {
        if (text[i] === "{") items.push(list());
        else if (text[i] === '"') {
          i++;
          let s = "";
          while (text[i] !== '"') {
            if (i >= text.length) throw new Error("unterminated");
            if (text[i] === "\\") i++;
            s += text[i++];
          }
          i++;
          items.push(s);
        } else if (text.startsWith("NULL", i)) { i += 4; items.push(null); }
        else throw new Error("unexpected " + text[i] + " at " + i);
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return items; }
        throw new Error("expected , or } at " + i);
      }
    };
    const value = list();
    if (i !== text.length) throw new Error("trailing text at " + i);
    return value;
  }`)

  let pieces = ["a", ",", "\"", "\\", "{", "}", " ", "NULL", "\\x", ""]

  it("renders a list of text that reads back as the same list", t => {
    t.expect(
      firstViolation(
        ~runs=3000,
        seed => {
          let random = makeRandom(seed)
          let element = () =>
            random->randomInt(8) === 0
              ? %raw(`null`)
              : Array.make(~length=random->randomInt(4), ())
                ->Array.map(_ => random->pick(pieces))
                ->Array.join("")
                ->(Utils.magic: string => unknown)
          let list = Array.make(~length=random->randomInt(4), ())->Array.map(
            _ =>
              random->randomInt(4) === 0
                ? Array.make(~length=1 + random->randomInt(2), ())
                  ->Array.map(_ => random->pick(pieces)->(Utils.magic: string => unknown))
                  ->(Utils.magic: array<unknown> => unknown)
                : element(),
          )
          let rendered = list->(Utils.magic: array<unknown> => unknown)->Sql.render
          switch rendered->parseArrayLiteral {
          | readBack =>
            show(readBack) === show(list)
              ? None
              : Some(`${show(list)} read back as ${show(readBack)}`)
          | exception exn =>
            Some(`${show(list)} rendered ${rendered}: ${exn->Utils.exnMessage->Option.getOr("")}`)
          }
        },
      ),
    ).toEqual(None)
  })

  let toWellFormed: string => string = %raw(`(s) => s.toWellFormed()`)
  let hasStorableEscapesOnly: string => bool = %raw(`(json) =>
    !/(?<=(?:^|[^\\])(?:\\\\)*)\\u(0000|d[89a-f][0-9a-f]{2})/.test(json)`)

  it("stringifies a document jsonb takes, which reads back cleaned", t => {
    let chars = ["a", "\\", "\"", "\u0000", "u0000", "ud800", "é"]
    let surrogates = [%raw(`"\uD800"`), %raw(`"\uDC00"`), %raw(`"😀"`)]
    t.expect(
      firstViolation(
        ~runs=3000,
        seed => {
          let random = makeRandom(seed)
          let text =
            Array.make(~length=random->randomInt(6), ())
            ->Array.map(
              _ => random->randomInt(4) === 0 ? random->pick(surrogates) : random->pick(chars),
            )
            ->Array.join("")
          let document = Dict.fromArray([(text, text)])->(Utils.magic: dict<string> => unknown)
          let stored = document->Sql.stringifyDocument
          // Lone surrogates are replaced before NULs go, so two halves a NUL
          // kept apart stay two replacement characters.
          let cleaned = text->toWellFormed->String.replaceAll("\u0000", "")
          let expected = Dict.fromArray([(cleaned, cleaned)])
          switch stored->JSON.parseOrThrow {
          | _ if !(stored->hasStorableEscapesOnly) => Some(`${show(text)} stored as ${stored}`)
          | readBack =>
            show(readBack) === show(expected)
              ? None
              : Some(`${show(text)} stored as ${stored}, read back ${show(readBack)}`)
          | exception _ => Some(`${show(text)} stored as unparseable ${stored}`)
          }
        },
      ),
    ).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// Frontier, CheckpointSequence and RollbackFloors, exhaustive over two chains
// each absent or at checkpoint 0..2 (probing a third the frontiers never
// name):
//
// F1 equals is equality of `get` on every chain;
// F2 mergeMin/mergeMax are pointwise over the chains either names, commutative,
//    associative and idempotent, and leave their inputs alone;
// F3 fromEntries(entries(f)) names the same chains at the same ids;
// F4 max is the largest id named, or the initial id;
// F5 a cursor's ids rise per chain from where the frontier left it, and under
//    a shared sequence are unique and rising across chains;
// F6 merging rollback floors keeps each chain's lowest floor and fork block.
// ---------------------------------------------------------------------------
describe("Frontier", () => {
  let chains = [1, 2]
  let probes = [1, 2, 3]
  let settings = [None, Some(0), Some(1), Some(2)]
  let frontiers = []
  settings->Array.forEach(first =>
    settings->Array.forEach(
      second => {
        let entries = []
        [(1, first), (2, second)]->Array.forEach(
          ((chain, setting)) =>
            switch setting {
            | Some(id) => entries->Array.push((chain->ChainId.fromInt, id->BigInt.fromInt))->ignore
            | None => ()
            },
        )
        frontiers->Array.push(entries)->ignore
      },
    )
  )
  let make = entries => Frontier.fromEntries(entries)
  let findAll = frontier =>
    probes->Array.map(chain => frontier->Frontier.find(chain->ChainId.fromInt))
  let getAll = frontier =>
    probes->Array.map(chain => frontier->Frontier.get(chain->ChainId.fromInt))
  let pointwise = (a, b, pick) =>
    probes->Array.map(chain => {
      let chain = chain->ChainId.fromInt
      switch (a->Frontier.find(chain), b->Frontier.find(chain)) {
      | (Some(x), Some(y)) => Some(pick(x, y))
      | (Some(x), None) | (None, Some(x)) => Some(x)
      | (None, None) => None
      }
    })

  it("compares, merges and round-trips every frontier pointwise", t => {
    let violations = []
    let fail = message => violations->Array.push(message)->ignore
    frontiers->Array.forEach(
      aEntries =>
        frontiers->Array.forEach(
          bEntries => {
            let a = make(aEntries)
            let b = make(bEntries)
            let label = `${show(aEntries)} ${show(bEntries)}`
            if Frontier.equals(a, b) !== (show(getAll(a)) === show(getAll(b))) {
              fail(`equals ${label}`)
            }
            let (aBefore, bBefore) = (show(a), show(b))
            [
              ("min", Frontier.mergeMin, (x, y) => x < y ? x : y),
              ("max", Frontier.mergeMax, (x, y) => x > y ? x : y),
            ]->Array.forEach(
              ((name, merge, pickOne)) => {
                if show(merge(a, b)->findAll) !== show(pointwise(a, b, pickOne)) {
                  fail(`${name} ${label}: ${show(merge(a, b)->findAll)}`)
                }
                if show(merge(a, b)->findAll) !== show(merge(b, a)->findAll) {
                  fail(`${name} not commutative ${label}`)
                }
                if show(merge(a, a)->findAll) !== show(a->findAll) {
                  fail(`${name} not idempotent ${label}`)
                }
                frontiers->Array.forEach(
                  cEntries => {
                    let c = make(cEntries)
                    if (
                      show(merge(merge(a, b), c)->findAll) !== show(merge(a, merge(b, c))->findAll)
                    ) {
                      fail(`${name} not associative ${label} ${show(cEntries)}`)
                    }
                  },
                )
              },
            )
            if show(a) !== aBefore || show(b) !== bBefore {
              fail(`merge changed an input ${label}`)
            }
          },
        ),
    )
    frontiers->Array.forEach(
      entries => {
        let frontier = make(entries)
        if (
          show(frontier->Frontier.entries->Frontier.fromEntries->findAll) !==
            show(frontier->findAll)
        ) {
          fail(`entries round trip ${show(entries)}`)
        }
        let expectedMax =
          entries->Array.reduce(Internal.initialCheckpointId, (acc, (_, id)) => id > acc ? id : acc)
        if frontier->Frontier.max !== expectedMax {
          fail(`max ${show(entries)}`)
        }
      },
    )
    t.expect(violations).toEqual([])
  })

  it("hands out rising ids per chain, unique across chains under one sequence", t => {
    t.expect(
      firstViolation(
        ~runs=2000,
        seed => {
          let random = makeRandom(seed)
          let entries = random->pick(frontiers)
          let frontier = make(entries)
          let before = show(frontier)
          let sequence: CheckpointSequence.t =
            random->randomInt(2) === 0 ? SharedAcrossChains : PerChain
          let cursor = sequence->CheckpointSequence.cursor(~frontier)
          let last = Dict.make()
          let allocated = []
          let violation = ref(None)
          for _ in 1 to 8 {
            let chain = random->pick(probes)->ChainId.fromInt
            let id = cursor->CheckpointSequence.next(~chainId=chain)
            let expected = switch sequence {
            | PerChain =>
              last
              ->ChainId.Dict.dangerouslyGetNonOption(chain)
              ->Option.getOr(frontier->Frontier.get(chain))
              ->BigInt.add(1n)
            | SharedAcrossChains =>
              allocated
              ->Utils.Array.last
              ->Option.getOr(frontier->Frontier.max)
              ->BigInt.add(1n)
            }
            if id !== expected && violation.contents->Option.isNone {
              violation :=
                Some(
                  `${show(entries)}: chain ${chain->ChainId.toString} got ${show(
                      id,
                    )}, expected ${show(expected)}`,
                )
            }
            last->ChainId.Dict.set(chain, id)
            allocated->Array.push(id)->ignore
          }
          if show(frontier) !== before {
            violation := Some(`the cursor changed its frontier ${show(entries)}`)
          }
          violation.contents
        },
      ),
    ).toEqual(None)
  })

  it("keeps each chain's lowest floor and fork block when rollbacks merge", t => {
    let violations = []
    let floorsOf = [] // (floors, (chain, floor, fork))
    [CheckpointSequence.SharedAcrossChains, PerChain]->Array.forEach(
      sequence =>
        chains->Array.forEach(
          chain =>
            [0, 1, 2]->Array.forEach(
              floor =>
                [5, 6]->Array.forEach(
                  fork =>
                    floorsOf
                    ->Array.push((
                      sequence,
                      RollbackFloors.make(
                        ~sequence,
                        ~chainIds=chains->Array.map(ChainId.fromInt),
                        ~reorgChainId=chain->ChainId.fromInt,
                        ~floorCheckpointId=floor->BigInt.fromInt,
                        ~forkBlockNumber=fork,
                      ),
                      (chain, floor, fork),
                    ))
                    ->ignore,
                ),
            ),
        ),
    )
    floorsOf->Array.forEach(
      ((sequenceA, a, aLabel)) =>
        floorsOf->Array.forEach(
          ((sequenceB, b, bLabel)) =>
            if sequenceA === sequenceB {
              let merged = RollbackFloors.merge(a, b)
              probes->Array.forEach(
                chain => {
                  let chain = chain->ChainId.fromInt
                  let lowest = (x, y) =>
                    switch (x, y) {
                    | (Some(x), Some(y)) => Some(x < y ? x : y)
                    | (Some(x), None) | (None, Some(x)) => Some(x)
                    | (None, None) => None
                    }
                  let floor = frontier =>
                    frontier.RollbackFloors.checkpointBounds.byChain->Frontier.find(chain)
                  if (
                    merged->floor !== lowest(a->floor, b->floor) ||
                      merged->RollbackFloors.forkBlockNumber(chain) !==
                        lowest(
                          a->RollbackFloors.forkBlockNumber(chain),
                          b->RollbackFloors.forkBlockNumber(chain),
                        )
                  ) {
                    violations
                    ->Array.push(`${show(aLabel)} ${show(bLabel)} chain ${chain->ChainId.toString}`)
                    ->ignore
                  }
                },
              )
            },
        ),
    )
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// ChainId and ChainMap:
//
// I1 a safe non-negative integer survives toString / normalizeOrThrow and keys
//    a dict the same way under ChainId.Dict and its string;
// I2 normalizeOrThrow refuses anything that is not such an integer;
// I3 ChainMap.get(keys[i]) is values[i], and mapWithKey keeps the order.
// ---------------------------------------------------------------------------
describe("ChainId", () => {
  it("round-trips every safe chain id through its string and a dict key", t => {
    t.expect(
      firstViolation(
        ~runs=3000,
        seed => {
          let random = makeRandom(seed)
          let id = switch random->randomInt(3) {
          | 0 => random->randomInt(100)->Int.toFloat
          | 1 => Math.floor(random() *. 4294967296.)
          | _ => 9007199254740991. -. random->randomInt(1000)->Int.toFloat
          }
          let chainId = id->(Utils.magic: float => ChainId.t)
          let dict = Dict.make()
          dict->ChainId.Dict.set(chainId, "v")
          let fromString = chainId->ChainId.toString->ChainId.normalizeOrThrow
          let fromNumber = chainId->ChainId.normalizeOrThrow
          fromString === chainId &&
          fromNumber === chainId &&
          dict->Dict.get(chainId->ChainId.toString) === Some("v")
            ? None
            : Some(`${id->Float.toString}`)
        },
      ),
    ).toEqual(None)
  })

  let refuses = value =>
    switch value->ChainId.normalizeOrThrow {
    | _ => false
    | exception _ => true
    }

  it("refuses a negative, fractional, unsafe or non-numeric id", t => {
    t.expect(
      [
        %raw(`-1`),
        %raw(`1.5`),
        %raw(`9007199254740992`),
        %raw(`"9007199254740993"`),
        %raw(`"abc"`),
        %raw(`""`),
        %raw(`NaN`),
      ]->Array.filter(value => !refuses(value)),
    ).toEqual([])
  })

  // counterexample: a string id is read with parseFloat, which stops at the
  // first character it can't read, so "1abc", " 1", "1e0" and "0x10" pass as
  // chains 1, 1, 1 and 0. Reachable: createTestIndexer's process takes chains
  // keyed by string, normalized here (TestIndexer.res:335), so
  // `chains: {"1abc": ...}` runs chain 1 instead of saying "Invalid chain ID".
  it_skip("refuses a string with anything but the id's digits", t => {
    t.expect(
      [%raw(`"1abc"`), %raw(`" 1"`), %raw(`"1e0"`), %raw(`"0x10"`)]->Array.filter(
        value => !refuses(value),
      ),
    ).toEqual([])
  })

  it("finds each key's own value in a chain map and keeps its order", t => {
    t.expect(
      firstViolation(
        ~runs=1000,
        seed => {
          let random = makeRandom(seed)
          let ids = []
          for _ in 1 to random->randomInt(6) {
            let id = random->pick([1., 10., 2., 137., 2494104990., 9007199254740991.])
            if !(ids->Array.includes(id)) {
              ids->Array.push(id)->ignore
            }
          }
          let entries =
            ids->Array.mapWithIndex((id, index) => (id->(Utils.magic: float => ChainId.t), index))
          let map = entries->ChainMap.fromArrayUnsafe
          let mapped = map->ChainMap.mapWithKey((chainId, value) => (chainId, value))
          let consistent =
            entries->Array.every(
              ((chainId, index)) =>
                map->ChainMap.get(chainId) === index &&
                map->ChainMap.has(chainId) &&
                mapped->ChainMap.get(chainId) == (chainId, index),
            ) &&
            show(map->ChainMap.keys) === show(ids) &&
            show(mapped->ChainMap.keys) === show(ids)
          consistent ? None : Some(show(ids))
        },
      ),
    ).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// Utils merges and retry delays:
//
// U1 mergeSortedUnique of two ascending unique arrays is their ascending union
//    (exhaustive over subsets of 0..4);
// U2 mergeSorted with `<=` is the stable sort of xs ++ ys;
// U3 Dict.mergeWith keeps every key either has and picks where both have one;
// U4 retryDelayMillis rises from 500 to a 5000 cap; Clock.jitter stays in
//    [delay/2, delay].
// ---------------------------------------------------------------------------
describe("Utils", () => {
  let subsets = {
    let all = []
    for mask in 0 to 31 {
      all
      ->Array.push(
        [0, 1, 2, 3, 4]->Array.filter(i => Int.bitwiseAnd(mask, Int.shiftLeft(1, i)) !== 0),
      )
      ->ignore
    }
    all
  }

  it("merges ascending unique arrays into their ascending union", t => {
    t.expect(
      pairViolations(
        subsets,
        (a, b) => {
          let expected =
            [0, 1, 2, 3, 4]->Array.filter(i => a->Array.includes(i) || b->Array.includes(i))
          let observed = Utils.Array.mergeSortedUnique(a, b)
          show(observed) === show(expected)
            ? None
            : Some(`${show(a)} ${show(b)}: ${show(observed)}`)
        },
      ),
    ).toEqual([])
  })

  it("merges sorted arrays as a stable sort, the left array first on ties", t => {
    t.expect(
      firstViolation(
        ~runs=3000,
        seed => {
          let random = makeRandom(seed)
          let sorted = side =>
            Array.make(~length=random->randomInt(5), ())
            ->Array.map(_ => random->randomInt(3))
            ->Array.toSorted((a, b) => Int.compare(a, b))
            ->Array.mapWithIndex((v, i) => (v, `${side}${i->Int.toString}`))
          let xs = sorted("x")
          let ys = sorted("y")
          let observed = Utils.Array.mergeSorted(((a, _), (b, _)) => a <= b, xs, ys)
          let expected = xs->Array.concat(ys)->Array.toSorted(((a, _), (b, _)) => Int.compare(a, b))
          show(observed) === show(expected)
            ? None
            : Some(`${show(xs)} ${show(ys)}: ${show(observed)}`)
        },
      ),
    ).toEqual(None)
  })

  it("merges dicts keyed by chain id pointwise", t => {
    let dicts = []
    [None, Some(0), Some(5)]->Array.forEach(
      first =>
        [None, Some(1), Some(5)]->Array.forEach(
          second => {
            let dict = Dict.make()
            first->Option.forEach(v => dict->Dict.set("1", v))
            second->Option.forEach(v => dict->Dict.set("137", v))
            dicts->Array.push(dict)->ignore
          },
        ),
    )
    t.expect(
      pairViolations(
        dicts,
        (a, b) => {
          let merged = Utils.Dict.mergeWith(a, b, Pervasives.max)
          let ok = ["1", "137", "2"]->Array.every(
            key =>
              merged->Dict.get(key) ==
                switch (a->Dict.get(key), b->Dict.get(key)) {
                | (Some(x), Some(y)) => Some(Pervasives.max(x, y))
                | (Some(x), None) | (None, Some(x)) => Some(x)
                | (None, None) => None
                },
          )
          ok ? None : Some(`${show(a)} ${show(b)}: ${show(merged)}`)
        },
      ),
    ).toEqual([])
  })

  it("backs off from 500ms to a 5s cap and jitters within half the delay", t => {
    let delays = Array.fromInitializer(
      ~length=65,
      attempt => ConnectionRetry.retryDelayMillis(~attempt),
    )
    let rising =
      delays->Array.everyWithIndex((delay, i) => i === 0 || delay >= delays->Array.getUnsafe(i - 1))
    let jitterViolations = []
    [0., 0.5, 0.9999999999]->Array.forEach(
      draw => {
        let clock = {...Clock.real, random: () => draw}
        for delay in 0 to 6000 {
          let jittered = clock->Clock.jitter(delay)
          if jittered < delay / 2 || jittered > delay {
            jitterViolations->Array.push((delay, draw))->ignore
          }
        }
      },
    )
    t.expect((
      delays->Array.getUnsafe(0),
      delays->Array.reduce(0, Math.Int.max),
      rising,
      jitterViolations,
    )).toEqual((500, 5000, true, []))
  })
})

// ---------------------------------------------------------------------------
// chainBuffer:
//
// A1 AddressRows.Table.dictKey names one (chain, contract, address): an
//    address's bytes never imitate the separator;
// A2 ContractMapping.make's ids do not depend on declaration order, name each
//    contract once, and idOf/nameOf invert each other.
// ---------------------------------------------------------------------------
describe("Address rows and contract ids", () => {
  it("keys every (chain, contract, address) of a small domain apart", t => {
    let keys = []
    [1., 12., 2494104990.]->Array.forEach(
      chainId =>
        [0, 1, 2, 12, 21]->Array.forEach(
          contractId =>
            [0, 124, 255]
            ->arraysUpTo(~maxLength=3)
            ->Array.forEach(
              bytes =>
                keys
                ->Array.push(
                  (
                    {
                      chainId: chainId->(Utils.magic: float => ChainId.t),
                      contractId,
                      address: Uint8Array.fromArray(bytes)->NodeJs.Buffer.fromUint8Array,
                    }: AddressRows.key
                  ),
                )
                ->ignore,
            ),
        ),
    )
    let seen = Dict.make()
    let collisions = []
    keys->Array.forEach(
      key => {
        let dictKey = key->AddressRows.Table.dictKey
        let shown = `${key.chainId->ChainId.toString}/${key.contractId->Int.toString}/${key.address->NodeJs.Buffer.toHex}`
        switch seen->Dict.get(dictKey) {
        | Some(other) => collisions->Array.push(`${other} and ${shown}`)->ignore
        | None => seen->Dict.set(dictKey, shown)
        }
      },
    )
    t.expect(collisions).toEqual([])
  })

  it("assigns contract ids whatever the declaration order", t => {
    let pool = ["Pool", "Factory", "ERC20", "pool", "Zeta", "_a", "a"]
    t.expect(
      firstViolation(
        ~runs=500,
        seed => {
          let random = makeRandom(seed)
          let names =
            Array.make(~length=1 + random->randomInt(6), ())->Array.map(_ => random->pick(pool))
          let shuffled = names->Array.toSorted((_, _) => random() < 0.5 ? -1. : 1.)
          let mapping = ContractMapping.make(~names)
          let other = ContractMapping.make(~names=shuffled)
          let unique = names->Array.filterWithIndex((name, i) => names->Array.indexOf(name) === i)
          let inverse =
            mapping
            ->ContractMapping.names
            ->Array.everyWithIndex(
              (name, id) =>
                mapping->ContractMapping.idOfOrThrow(name) === id &&
                  mapping->ContractMapping.nameOfOrThrow(id) === name,
            )
          show(mapping->ContractMapping.names) === show(other->ContractMapping.names) &&
          mapping->ContractMapping.names->Array.length === unique->Array.length &&
          inverse
            ? None
            : Some(
                `${show(names)}: ${show(mapping->ContractMapping.names)}, shuffled ${show(
                    other->ContractMapping.names,
                  )}`,
              )
        },
      ),
    ).toEqual(None)
  })
})
