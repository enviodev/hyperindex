// The contract name <-> id mapping every stored address row references: a
// name's position in `names` is the id `envio_contracts` holds and
// `envio_addresses.contract_id` points at. Ids must mean the same thing on
// every chain and across restarts, so a mapping is built once — from the whole
// config, never from a filtered subset — and read everywhere else.
type t = {
  // Id order. Index i is the name of contract id i.
  names: array<string>,
  idByName: dict<int>,
}

let indexNames = (names: array<string>): t => {
  let idByName = Dict.make()
  names->Array.forEachWithIndex((name, id) => idByName->Dict.set(name, id))
  {names, idByName}
}

// Ids are 0-based positions in a smallint column, so 32768 contracts fit.
let maxContracts = 32768

// Names in any order; the codec puts them in byte order so the ids never depend
// on the order contracts happen to be declared in.
let make = (~names: array<string>): t => {
  let canonical = Core.getAddon().canonicalContractNames(names)
  if canonical->Array.length > maxContracts {
    JsError.throwWithMessage(
      `The indexer declares ${canonical
        ->Array.length
        ->Int.toString} contracts, more than the ${maxContracts->Int.toString} a smallint contract id can hold.`,
    )
  }
  indexNames(canonical)
}

let names = (mapping: t) => mapping.names

let idOfOrThrow = (mapping: t, name) =>
  switch mapping.idByName->Utils.Dict.dangerouslyGetNonOption(name) {
  | Some(id) => id
  | None =>
    JsError.throwWithMessage(`Contract "${name}" is missing from the indexer's contract list.`)
  }

let nameOfOrThrow = (mapping: t, id) =>
  switch mapping.names->Array.get(id) {
  | Some(name) => name
  | None =>
    JsError.throwWithMessage(
      `Contract id ${id->Int.toString} is outside the indexer's contract list.`,
    )
  }
