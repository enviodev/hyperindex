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
