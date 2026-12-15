type paramMeta = Internal.paramMeta

let splitTupleComponents = (inner: string): array<string> => {
  let components = []
  let depth = ref(0)
  let start = ref(0)
  for i in 0 to inner->String.length - 1 {
    let ch = inner->String.charAt(i)
    if ch == "(" {
      depth := depth.contents + 1
    } else if ch == ")" {
      depth := depth.contents - 1
    } else if ch == "," && depth.contents == 0 {
      components->Array.push(inner->String.slice(~start=start.contents, ~end=i))->ignore
      start := i + 1
    }
  }

  // Last component
  if start.contents < inner->String.length {
    components
    ->Array.push(inner->String.slice(~start=start.contents))
    ->ignore
  }
  components
}

// ============== ABI type → S.schema mapping ==============

let rec abiTypeToSchema = (abiType: string): S.t<unknown> => {
  // Handle array types: "type[]" or "type[N]"
  if abiType->String.endsWith("]") {
    let bracketIdx = abiType->String.lastIndexOf("[")
    let baseType = abiType->String.slice(~start=0, ~end=bracketIdx)
    S.array(abiTypeToSchema(baseType))->S.toUnknown
  } else if abiType->String.startsWith("(") && abiType->String.endsWith(")") {
    // Tuple type: "(type1,type2,...)"
    let inner = abiType->String.slice(~start=1, ~end=abiType->String.length - 1)
    let components = splitTupleComponents(inner)
    let schemas = components->Array.map(c => abiTypeToSchema(c->String.trim))
    S.tuple(s => {
      schemas->Array.mapWithIndex((schema, i) => s.item(i, schema))
    })->S.toUnknown
  } else {
    switch abiType {
    | "address" => Address.schema->S.toUnknown
    | "bool" => S.bool->S.toUnknown
    | "string" | "bytes" => S.string->S.toUnknown
    | t if t->String.startsWith("uint") => Utils.BigInt.schema->S.toUnknown
    | t if t->String.startsWith("int") => Utils.BigInt.schema->S.toUnknown
    | t if t->String.startsWith("bytes") => S.string->S.toUnknown
    | other => JsError.throwWithMessage(`Unsupported ABI type: ${other}`)
    }
  }
}

// ============== Named-tuple (struct) schema helpers ==============

// Build an object schema that honours component names: whenever an event param
// (or nested field) has components, decode/serialize it as an object with
// named fields rather than a positional tuple. Walks through array wrappers so
// `struct[]` still produces `array<{...}>`. `~leafSchema` picks the per-ABI
// schema for non-tuple leaves.
let rec componentsToObjectSchema = (
  ~leafSchema: string => S.t<unknown>,
  abiType: string,
  components: array<paramMeta>,
): S.t<unknown> => {
  if abiType->String.endsWith("]") {
    let bracketIdx = abiType->String.lastIndexOf("[")
    let baseType = abiType->String.slice(~start=0, ~end=bracketIdx)
    S.array(componentsToObjectSchema(~leafSchema, baseType, components))->S.toUnknown
  } else {
    S.object(s => {
      let dict = Dict.make()
      components->Array.forEach(c => {
        let childSchema = switch c.components {
        | Some(sub) => componentsToObjectSchema(~leafSchema, c.abiType, sub)
        | None => leafSchema(c.abiType)
        }
        dict->Dict.set(c.name, s.field(c.name, childSchema))
      })
      dict
    })->S.toUnknown
  }
}

// ============== Build paramsRawEventSchema ==============

let buildParamsSchema = (params: array<paramMeta>): S.t<Internal.eventParams> => {
  if params->Array.length == 0 {
    S.literal(%raw(`null`))
    ->S.shape(_ => ())
    ->(Utils.magic: S.t<unit> => S.t<Internal.eventParams>)
  } else {
    S.object(s => {
      let dict = Dict.make()
      params->Array.forEach(p => {
        // Indexed structs arrive as keccak256 topic hashes (single hex
        // strings), so they keep the positional/leaf path; only non-indexed
        // tuple params get the named-object shape that the HyperSync decoder
        // (componentsToRemapper) produces.
        let paramSchema = switch p.components {
        | Some(components) if !p.indexed =>
          componentsToObjectSchema(~leafSchema=abiTypeToSchema, p.abiType, components)
        | _ => abiTypeToSchema(p.abiType)
        }
        dict->Dict.set(p.name, s.field(p.name, paramSchema))
      })
      dict
    })->(Utils.magic: S.t<dict<unknown>> => S.t<Internal.eventParams>)
  }
}

// ============== Indexed param topic encoders ==============

let getTopicEncoder = (abiType: string): (unknown => EvmTypes.Hex.t) =>
  value => Core.getAddon().encodeIndexedTopic(~abiType, ~value)

// ============== Field selection ==============

// What config.yaml selects for an event, as Rust resolved it.
let resolveFieldSelection = (
  ~blockFields: array<Internal.evmBlockField>,
  ~transactionFields: array<Internal.evmTransactionField>,
) =>
  Internal.makeFieldSelection(
    ~blockFields=Utils.Set.fromArray(
      blockFields->(Utils.magic: array<Internal.evmBlockField> => array<string>),
    ),
    ~transactionFields=Utils.Set.fromArray(
      transactionFields->(Utils.magic: array<Internal.evmTransactionField> => array<string>),
    ),
    ~blockMaskFn=Evm.eventBlockFieldMask,
    ~transactionMaskFn=Evm.eventTransactionFieldMask,
  )

// ============== Build complete EVM event config ==============

let buildEvmEventConfig = (
  ~contractName: string,
  ~eventName: string,
  ~sighash: option<string>,
  ~params: array<paramMeta>,
  ~blockFields: array<Internal.evmBlockField>=[],
  ~transactionFields: array<Internal.evmTransactionField>=[],
): Internal.evmEventConfig => {
  let topicCount =
    params->Array.reduce(sighash->Option.isSome ? 1 : 0, (acc, p) => p.indexed ? acc + 1 : acc)

  {
    name: eventName,
    contractName,
    paramsRawEventSchema: buildParamsSchema(params),
    fieldSelection: resolveFieldSelection(~blockFields, ~transactionFields),
    sighash,
    topicCount,
    paramsMetadata: params,
  }
}

// ============== Build SVM instruction event config ==============

let buildSvmInstructionEventConfig = (
  ~contractName: string,
  ~instructionName: string,
  ~programId: SvmTypes.Pubkey.t,
  ~discriminator: option<string>,
  ~accounts: array<Internal.svmAccountSlot>=[],
  ~args: JSON.t=JSON.Null,
  ~definedTypes: JSON.t=JSON.Null,
): Internal.svmInstructionEventConfig => {
  let paramsSchema =
    S.json(~validate=false)
    ->Utils.Schema.coerceToJsonPgType
    ->(Utils.magic: S.t<JSON.t> => S.t<Internal.eventParams>)

  let fieldSelection = Internal.makeFieldSelection(
    ~blockFields=Utils.Set.fromArray(["slot"]),
    ~transactionFields=Utils.Set.make(),
    ~blockMaskFn=Svm.eventBlockFieldMask,
    ~transactionMaskFn=Svm.eventTransactionFieldMask,
  )
  {
    name: instructionName,
    contractName,
    paramsRawEventSchema: paramsSchema,
    programId,
    discriminator,
    fieldSelection,
    accounts,
    args,
    definedTypes,
  }
}

// ============== Build Fuel event config ==============

let buildFuelEventConfig = (
  ~contractName: string,
  ~eventName: string,
  ~kind: string,
  ~sighash: string,
  ~rawAbi: JSON.t,
): Internal.fuelEventConfig => {
  let fuelKind = switch kind {
  | "logData" => Internal.LogData({logId: sighash, abi: rawAbi})
  | "mint" => Mint
  | "burn" => Burn
  | "transfer" => Transfer
  | "call" => Call
  | other => JsError.throwWithMessage(`Unsupported Fuel event kind: ${other}`)
  }
  let paramsSchema = switch kind {
  | "mint" | "burn" =>
    Internal.fuelSupplyParamsSchema->(
      Utils.magic: S.t<Internal.fuelSupplyParams> => S.t<Internal.eventParams>
    )

  | "transfer" | "call" =>
    Internal.fuelTransferParamsSchema->(
      Utils.magic: S.t<Internal.fuelTransferParams> => S.t<Internal.eventParams>
    )

  | "logData" =>
    S.json(~validate=false)
    ->Utils.Schema.coerceToJsonPgType
    ->(Utils.magic: S.t<JSON.t> => S.t<Internal.eventParams>)
  | other => JsError.throwWithMessage(`Unsupported Fuel event kind: ${other}`)
  }
  {
    name: eventName,
    contractName,
    paramsRawEventSchema: paramsSchema,
    // Fuel keeps the transaction inline on the payload, so nothing is selected
    // for it; the block is materialised from the store with the full
    // always-queried trio.
    fieldSelection: Internal.makeFieldSelection(
      ~blockFields=Utils.Set.fromArray(Fuel.blockFields),
      ~transactionFields=Utils.Set.fromArray(Fuel.transactionFields),
      ~blockMaskFn=Fuel.eventBlockFieldMask,
      ~transactionMaskFn=Fuel.eventTransactionFieldMask,
    ),
    kind: fuelKind,
  }
}
