// The filters of a table whose matches are at hand, kept as rows change.

open PlannedRun

let valuesNamed = (filter: EntityFilter.t) =>
  switch filter->EntityFilter.asSingleOperator {
  | Some((fieldName, "_eq", value)) => Some((fieldName, [value]))
  | Some((fieldName, "_in", values)) => Some((fieldName, values->EntityFilter.asArray))
  | Some(_) | None => None
  }

let add = ({byField, others}: knownFilters, cell: cell, {parsed}: filter) =>
  switch parsed->valuesNamed {
  | None => others->Array.push(cell)->ignore
  | Some((fieldName, values)) =>
    let {keyOf, byValue} = switch byField->Array.find(field => field.fieldName === fieldName) {
    | Some(field) => field
    | None =>
      let field = {
        fieldName,
        keyOf: EntityFilter.makeValueKey(~table=cell.table.entityConfig.table, ~fieldName),
        byValue: Map.make(),
      }
      byField->Array.push(field)->ignore
      field
    }
    values->Array.forEach(value => {
      let cells = byValue->Utils.Map.getOrAdd(value->keyOf, () => [])
      if !(cells->Array.includes(cell)) {
        cells->Array.push(cell)->ignore
      }
    })
  }

let compare = (filterCell: cell, cell, row: row) =>
  switch filterCell.filter->Null.toOption {
  | Some({matches, matching}) =>
    switch row->Null.toOption {
    | Some(entity) if matches(entity) => matching->Set.add(cell)
    | _ => matching->Set.delete(cell)->ignore
    }
  | None => ()
  }

// The row at hand was `before`, or not at hand and matches none of them.
let update = ({byField, others}: knownFilters, cell: cell, ~before: row, row) => {
  byField->Array.forEach(({fieldName, keyOf, byValue}) => {
    let compareWhereEqual = (of_: row) =>
      switch of_->Null.toOption {
      | Some(entity) =>
        let value = entity->EntityFilter.getField(fieldName)
        if !(value->EntityFilter.nullish) {
          byValue
          ->Map.get(value->keyOf)
          ->Option.forEach(cells =>
            cells->Array.forEach(filterCell => filterCell->compare(cell, row))
          )
        }
      | None => ()
      }
    compareWhereEqual(before)
    if row !== before {
      compareWhereEqual(row)
    }
  })
  others->Array.forEach(filterCell => filterCell->compare(cell, row))
}

// The rows put at hand between two hand-overs, for a filter learned later to be compared with
// few of them.
type rec left = {
  // The hand-over that tells of them.
  leftIn: int,
  cells: array<cell>,
  indexes: array<leftIndex>,
  // Some row at hand was let go of since.
  mutable isAnyLost: bool,
}

// By the value of one field.
and leftIndex = {
  table: table,
  field: string,
  keyOf: unknown => unknown,
  byValue: Map.t<unknown, array<cell>>,
  // So many of `cells` are in it.
  mutable indexed: int,
}

let indexOf = (left: left, table: table, field) => {
  let index = switch left.indexes->Array.find(index =>
    index.table === table && index.field === field
  ) {
  | Some(index) => index
  | None =>
    let index = {
      table,
      field,
      keyOf: EntityFilter.makeValueKey(~table=table.entityConfig.table, ~fieldName=field),
      byValue: Map.make(),
      indexed: 0,
    }
    left.indexes->Array.push(index)->ignore
    index
  }
  for at in index.indexed to left.cells->Array.length - 1 {
    let cell = left.cells->Array.getUnsafe(at)
    switch cell.row->Null.toOption {
    | Some(entity) if cell.table === table =>
      let value = entity->EntityFilter.getField(field)
      if !(value->EntityFilter.nullish) {
        index.byValue->Utils.Map.getOrAdd(value->index.keyOf, () => [])->Array.push(cell)->ignore
      }
    | _ => ()
    }
  }
  index.indexed = left.cells->Array.length
  index
}

// Those of them that may match.
let mayMatch = (left: left, table: table, filter: EntityFilter.t) =>
  switch filter->valuesNamed {
  | None => left.cells->Array.filter(cell => cell.table === table)
  | Some((field, values)) =>
    let {keyOf, byValue} = left->indexOf(table, field)
    values->Array.flatMap(value => byValue->Map.get(value->keyOf)->Option.getOr([]))
  }
