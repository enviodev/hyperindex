open Vitest

describe("ContractMapping", () => {
  it("assigns ids by canonical order, whatever order the config declares", t => {
    let mapping = ContractMapping.make(~names=["B", "A"])
    t.expect({
      "names": mapping->ContractMapping.names,
      "idOfA": mapping->ContractMapping.idOfOrThrow("A"),
      "idOfB": mapping->ContractMapping.idOfOrThrow("B"),
      "nameOf0": mapping->ContractMapping.nameOfOrThrow(0),
      // Declaration order must not reach the ids: both orders map identically.
      "reversedDeclarationNames": ContractMapping.make(~names=["A", "B"])->ContractMapping.names,
    }).toEqual({
      "names": ["A", "B"],
      "idOfA": 0,
      "idOfB": 1,
      "nameOf0": "A",
      "reversedDeclarationNames": ["A", "B"],
    })
  })

  it("throws for a name no contract claims", t =>
    t->toThrowErrorEqual(
      () => ContractMapping.make(~names=["A"])->ContractMapping.idOfOrThrow("B"),
      `Contract "B" is missing from the indexer's contract list.`,
    )
  )

  it("throws for an id outside the list", t =>
    t->toThrowErrorEqual(
      () => ContractMapping.make(~names=["A"])->ContractMapping.nameOfOrThrow(1),
      `Contract id 1 is outside the indexer's contract list.`,
    )
  )

  it("refuses more contracts than a smallint id can hold", t =>
    t->toThrowErrorEqual(
      () =>
        ContractMapping.make(
          ~names=Array.make(~length=ContractMapping.maxContracts + 1, "")->Array.mapWithIndex(
            (_, i) => `C${i->Int.toString}`,
          ),
        ),
      `The indexer declares 32769 contracts, more than the 32768 a smallint contract id can hold.`,
    )
  )
})
