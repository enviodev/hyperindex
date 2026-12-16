//! Executable proofs (and ignored counterexamples) of the invariants the
//! buffer's sorted tables, `merge` and `page` rely on without the type system
//! enforcing them. Each test names the invariant id it checks.

use std::collections::BTreeMap;

use proptest::prelude::*;

use super::evm;
use super::table::{
    ColumnKind, LAST_BLOCK, MAX_POSITION, RowRef, Schema, Snapshot, Table, block_of_key, make_key,
    position_of_key,
};
use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::merge::first_hash_mismatch;
use crate::chain_buffer::page::PageData;

// ---------------------------------------------------------------------------
// K1/K2: key packing.
// ---------------------------------------------------------------------------

fn edge_values(max: u64) -> Vec<u64> {
    let mut values: Vec<u64> = (0..64).collect();
    values.extend([max / 2, max / 2 + 1, max - 1, max]);
    values.sort_unstable();
    values.dedup();
    values
}

/// K1: for block <= LAST_BLOCK and position <= MAX_POSITION, `make_key` is
/// inverted by `block_of_key`/`position_of_key`; K2: it is order-preserving
/// (lexicographic (block, position) order equals key order).
#[test]
fn k1_k2_make_key_round_trips_and_preserves_order_on_edges() {
    let mut previous = None;
    for block in edge_values(LAST_BLOCK) {
        for position in edge_values(MAX_POSITION) {
            let key = make_key(block, position);
            assert_eq!(
                (block_of_key(key), u64::from(position_of_key(key))),
                (block, position)
            );
            if let Some(previous) = previous {
                assert!(previous < key, "{previous} !< {key}");
            }
            previous = Some(key);
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    /// K1/K2 on random in-range inputs.
    #[test]
    fn k1_k2_make_key_round_trips_and_preserves_order(
        a in (0..=LAST_BLOCK, 0..=MAX_POSITION),
        b in (0..=LAST_BLOCK, 0..=MAX_POSITION),
    ) {
        let (ka, kb) = (make_key(a.0, a.1), make_key(b.0, b.1));
        prop_assert_eq!((block_of_key(ka), u64::from(position_of_key(ka))), a);
        prop_assert_eq!(ka.cmp(&kb), a.cmp(&b));
    }
}

/// K1 counterexample: a block past LAST_BLOCK silently loses its high bits
/// and collides with a low block. Nothing in `make_key` (or the push_* row
/// builders) checks the block.
#[test]
#[ignore = "counterexample: make_key(LAST_BLOCK + 1, 0) == make_key(0, 0); block bits are not checked"]
fn k1_counterexample_block_past_last_block_wraps() {
    assert_eq!(block_of_key(make_key(LAST_BLOCK + 1, 0)), LAST_BLOCK + 1);
}

// ---------------------------------------------------------------------------
// Table model.
// ---------------------------------------------------------------------------

const U32_COLUMN: usize = 0;
const U64_COLUMN: usize = 1;
const FIXED_COLUMN: usize = 2;
const VAR_COLUMN: usize = 3;

fn model_schema(has_tiebreak: bool, has_fetched: bool) -> Schema {
    Schema {
        columns: vec![
            ColumnKind::U32,
            ColumnKind::U64,
            ColumnKind::Fixed(2),
            ColumnKind::Var,
        ],
        has_tiebreak,
        has_fetched,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Cells {
    u32: Option<u32>,
    u64: Option<u64>,
    fixed: Option<[u8; 2]>,
    var: Option<Vec<u8>>,
}

#[derive(Clone, Debug)]
struct GenRow {
    block: u64,
    position: u64,
    tiebreak: u64,
    fetched: u64,
    cells: Cells,
    /// A var value set before `cells.var`, which must be overwritten.
    var_overwritten: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ModelRow {
    fetched: u64,
    cells: Cells,
}

/// (key, tiebreak) -> row.
type Model = BTreeMap<(u64, u64), ModelRow>;

fn cells_strategy() -> impl Strategy<Value = Cells> {
    (
        proptest::option::of(any::<u32>()),
        proptest::option::of(any::<u64>()),
        proptest::option::of(any::<[u8; 2]>()),
        proptest::option::of(proptest::collection::vec(any::<u8>(), 0..4)),
    )
        .prop_map(|(u32, u64, fixed, var)| Cells {
            u32,
            u64,
            fixed,
            var,
        })
}

fn row_strategy() -> impl Strategy<Value = GenRow> {
    (
        0u64..6,
        0u64..3,
        0u64..2,
        0u64..16,
        cells_strategy(),
        proptest::option::of(proptest::collection::vec(any::<u8>(), 0..4)),
    )
        .prop_map(
            |(block, position, tiebreak, fetched, cells, var_overwritten)| GenRow {
                block,
                position,
                tiebreak,
                fetched,
                cells,
                var_overwritten,
            },
        )
}

fn build_chunk(table: &Table, rows: &[GenRow]) -> super::table::Chunk {
    let mut builder = table.builder();
    for row in rows {
        builder.push_row(make_key(row.block, row.position), row.tiebreak, row.fetched);
        builder.set_optional_u64(U32_COLUMN, row.cells.u32.map(u64::from));
        builder.set_optional_u64(U64_COLUMN, row.cells.u64);
        builder.set_optional_bytes(FIXED_COLUMN, row.cells.fixed.as_ref().map(|v| &v[..]));
        if row.cells.var.is_some() {
            builder.set_optional_bytes(VAR_COLUMN, row.var_overwritten.as_deref());
        }
        builder.set_optional_bytes(VAR_COLUMN, row.cells.var.as_deref());
    }
    builder.finish()
}

fn fill(stored: &mut ModelRow, incoming: &ModelRow) {
    stored.fetched |= incoming.fetched;
    let (s, i) = (&mut stored.cells, &incoming.cells);
    if s.u32.is_none() {
        s.u32 = i.u32;
    }
    if s.u64.is_none() {
        s.u64 = i.u64;
    }
    if s.fixed.is_none() {
        s.fixed = i.fixed;
    }
    if s.var.is_none() {
        s.var.clone_from(&i.var);
    }
}

/// The model of `ChunkBuilder::finish`: rows of one sort key fold in push
/// order, the first one's cells filled from the later ones.
fn model_chunk(rows: &[GenRow], schema: &Schema) -> Model {
    let mut chunk = Model::new();
    for row in rows {
        let sort_key = (
            make_key(row.block, row.position),
            if schema.has_tiebreak { row.tiebreak } else { 0 },
        );
        let incoming = ModelRow {
            fetched: if schema.has_fetched {
                row.fetched
            } else {
                u64::MAX
            },
            cells: row.cells.clone(),
        };
        match chunk.get_mut(&sort_key) {
            Some(stored) => fill(stored, &incoming),
            None => {
                chunk.insert(sort_key, incoming);
            }
        }
    }
    chunk
}

/// The model of `Table::merge`: returns the rows that were new.
fn model_merge(model: &mut Model, incoming: &Model) -> usize {
    let mut added = 0;
    for (sort_key, row) in incoming {
        match model.get_mut(sort_key) {
            Some(stored) => fill(stored, row),
            None => {
                model.insert(*sort_key, row.clone());
                added += 1;
            }
        }
    }
    added
}

fn model_remove(model: &mut Model, from: u64, to: u64) -> usize {
    let before = model.len();
    model.retain(|(key, _), _| !(from <= block_of_key(*key) && block_of_key(*key) <= to));
    before - model.len()
}

type Described = ((u64, u64), ModelRow);

fn describe(row: RowRef<'_>) -> Described {
    (
        (row.key(), row.tiebreak()),
        ModelRow {
            fetched: row.fetched(),
            cells: Cells {
                u32: row.u32_at(U32_COLUMN),
                u64: row.u64_at(U64_COLUMN),
                fixed: row
                    .bytes_at(FIXED_COLUMN)
                    .map(|bytes| <[u8; 2]>::try_from(bytes).unwrap()),
                var: row.bytes_at(VAR_COLUMN).map(<[u8]>::to_vec),
            },
        },
    )
}

fn model_range(model: &Model, from: u64, to: u64) -> Vec<Described> {
    model
        .iter()
        .filter(|((key, _), _)| from <= block_of_key(*key) && block_of_key(*key) <= to)
        .map(|(sort_key, row)| (*sort_key, row.clone()))
        .collect()
}

const BLOCK_DOMAIN: u64 = 7;

/// Checks every read of the table against the model.
fn check_table(table: &Table, model: &Model) -> Result<(), TestCaseError> {
    // T1: len() is the number of distinct (key, tiebreak) rows.
    prop_assert_eq!(table.len(), model.len());
    // T2: a full scan is strictly sorted by (key, tiebreak) and equals the model.
    let all: Vec<Described> = table
        .rows_in_block_range(0, LAST_BLOCK)
        .map(describe)
        .collect();
    prop_assert_eq!(&all, &model_range(model, 0, LAST_BLOCK));
    for from in 0..=BLOCK_DOMAIN {
        for to in 0..=BLOCK_DOMAIN {
            // T3: rows_in_block_range returns exactly the rows of [from, to].
            let range: Vec<Described> = table.rows_in_block_range(from, to).map(describe).collect();
            let expected = model_range(model, from, to);
            prop_assert_eq!(table.count_in_block_range(from, to), expected.len());
            prop_assert_eq!(range, expected);
        }
        // T4: rows_down_from_block is the reverse of the rows at or below it.
        let down: Vec<Described> = table.rows_down_from_block(from).map(describe).collect();
        let mut expected = model_range(model, 0, from);
        expected.reverse();
        prop_assert_eq!(down, expected);
        // T5: block_number_of_row_at counts rows from the first at or above `from`.
        let above: Vec<u64> = model_range(model, from, LAST_BLOCK)
            .iter()
            .map(|((key, _), _)| block_of_key(*key))
            .collect();
        for offset in 0..=above.len() + 1 {
            prop_assert_eq!(
                table.block_number_of_row_at(from, offset),
                above.get(offset).copied()
            );
        }
    }
    // T6: find hits exactly the stored sort keys.
    for block in 0..=BLOCK_DOMAIN {
        for position in 0..3 {
            for tiebreak in 0..3 {
                let sort_key = (make_key(block, position), tiebreak);
                prop_assert_eq!(
                    table.find(sort_key.0, sort_key.1).map(describe),
                    model.get(&sort_key).map(|row| (sort_key, row.clone()))
                );
            }
        }
    }
    Ok(())
}

fn check_snapshot(snapshot: &Snapshot, model: &Model) -> Result<(), TestCaseError> {
    let all: Vec<Described> = snapshot
        .rows_in_block_range(0, LAST_BLOCK)
        .map(describe)
        .collect();
    prop_assert_eq!(&all, &model_range(model, 0, LAST_BLOCK));
    for from in 0..=BLOCK_DOMAIN {
        for to in from..=BLOCK_DOMAIN {
            let range: Vec<Described> = snapshot
                .rows_in_block_range(from, to)
                .map(describe)
                .collect();
            prop_assert_eq!(range, model_range(model, from, to));
        }
    }
    for (sort_key, row) in model {
        prop_assert_eq!(
            snapshot.find(sort_key.0, sort_key.1).map(describe),
            Some((*sort_key, row.clone()))
        );
    }
    Ok(())
}

#[derive(Clone, Debug)]
enum Op {
    Merge(Vec<GenRow>),
    /// A second table built from these chunks, merged in with `merge_table`.
    MergeTable(Vec<Vec<GenRow>>),
    Remove(u64, u64),
    Snapshot,
}

fn op_strategy() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => proptest::collection::vec(row_strategy(), 0..10).prop_map(Op::Merge),
        2 => proptest::collection::vec(proptest::collection::vec(row_strategy(), 0..6), 0..4)
            .prop_map(Op::MergeTable),
        2 => (0u64..BLOCK_DOMAIN + 1, 0u64..BLOCK_DOMAIN + 1).prop_map(|(a, b)| Op::Remove(a, b)),
        1 => Just(Op::Snapshot),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// T1-T9: any sequence of merges, table merges and removals keeps the
    /// table equal to the BTreeMap model, every read agrees with it, the
    /// counts `merge`/`remove_block_range` return are exact, and a snapshot
    /// keeps reading the rows of its moment (T9).
    #[test]
    fn t_table_matches_btreemap_model(
        has_tiebreak in any::<bool>(),
        has_fetched in any::<bool>(),
        ops in proptest::collection::vec(op_strategy(), 1..12),
    ) {
        let schema = model_schema(has_tiebreak, has_fetched);
        let mut table = Table::new(schema.clone());
        let mut model = Model::new();
        let mut snapshots: Vec<(Snapshot, Model)> = Vec::new();
        for op in ops {
            match op {
                Op::Merge(rows) => {
                    let chunk = build_chunk(&table, &rows);
                    // T7: a built chunk is sorted, deduplicated and folded.
                    let folded = model_chunk(&rows, &schema);
                    prop_assert_eq!(chunk.len(), folded.len());
                    let added = table.merge(chunk);
                    // T8: merge returns the number of new sort keys.
                    prop_assert_eq!(added, model_merge(&mut model, &folded));
                }
                Op::MergeTable(chunks) => {
                    let mut other = Table::new(schema.clone());
                    let mut other_model = Model::new();
                    for rows in &chunks {
                        other.merge(build_chunk(&other, rows));
                        model_merge(&mut other_model, &model_chunk(rows, &schema));
                    }
                    check_table(&other, &other_model)?;
                    prop_assert_eq!(table.merge_table(&other), model_merge(&mut model, &other_model));
                }
                Op::Remove(from, to) => {
                    prop_assert_eq!(table.remove_block_range(from, to), model_remove(&mut model, from, to));
                }
                Op::Snapshot => snapshots.push((table.snapshot(), model.clone())),
            }
            check_table(&table, &model)?;
        }
        for (snapshot, model) in &snapshots {
            check_snapshot(snapshot, model)?;
        }
    }

    /// T10: merging the same chunk twice changes nothing the second time
    /// (idempotence), and merge order of two disjoint-key chunks does not
    /// matter.
    #[test]
    fn t10_merge_is_idempotent(
        rows in proptest::collection::vec(row_strategy(), 0..12),
        base in proptest::collection::vec(row_strategy(), 0..12),
    ) {
        let schema = model_schema(false, true);
        let mut table = Table::new(schema.clone());
        table.merge(build_chunk(&table, &base));
        table.merge(build_chunk(&table, &rows));
        let once: Vec<Described> = table.rows_in_block_range(0, LAST_BLOCK).map(describe).collect();
        let added = table.merge(build_chunk(&table, &rows));
        let twice: Vec<Described> = table.rows_in_block_range(0, LAST_BLOCK).map(describe).collect();
        prop_assert_eq!((added, twice), (0, once));
    }
}

/// T3 at the top of the key space: rows of LAST_BLOCK and LAST_BLOCK - 1 at
/// every position but the very last are found by range reads and removed by
/// `remove_block_range(_, LAST_BLOCK)`.
#[test]
fn t3_range_reads_reach_last_block_below_the_last_position() {
    let mut table = Table::new(model_schema(false, false));
    let mut builder = table.builder();
    let keys = [
        make_key(0, 0),
        make_key(LAST_BLOCK - 1, MAX_POSITION),
        make_key(LAST_BLOCK, 0),
        make_key(LAST_BLOCK, MAX_POSITION - 1),
    ];
    for key in keys {
        builder.push_row(key, 0, 0);
    }
    table.merge(builder.finish());
    let read: Vec<u64> = table
        .rows_in_block_range(LAST_BLOCK - 1, LAST_BLOCK)
        .map(|row| row.key())
        .collect();
    let counted = table.count_in_block_range(LAST_BLOCK, LAST_BLOCK);
    let removed = table.remove_block_range(1, LAST_BLOCK);
    assert_eq!(
        (read, counted, removed, table.len()),
        (keys[1..].to_vec(), 2, 3, 1)
    );
}

/// T3 counterexample: `key_after_block(LAST_BLOCK)` is u64::MAX, an exclusive
/// bound that equals the key of (LAST_BLOCK, MAX_POSITION), so that one row is
/// outside every range read, count and removal.
#[test]
#[ignore = "counterexample: the row keyed u64::MAX (LAST_BLOCK, MAX_POSITION) is invisible to block-range reads"]
fn t3_counterexample_the_last_key_is_outside_every_range() {
    let mut table = Table::new(model_schema(false, false));
    let mut builder = table.builder();
    builder.push_row(make_key(LAST_BLOCK, MAX_POSITION), 0, 0);
    table.merge(builder.finish());
    assert_eq!(
        (
            table.rows_in_block_range(0, LAST_BLOCK).count(),
            table.count_in_block_range(LAST_BLOCK, LAST_BLOCK),
            table.rows_down_from_block(LAST_BLOCK).count(),
            table.remove_block_range(0, LAST_BLOCK),
        ),
        (1, 1, 1, 1)
    );
}

/// T5 counterexample: `from_block` past LAST_BLOCK wraps in
/// `first_key_of_block` and starts the count from block 0.
#[test]
#[ignore = "counterexample: block_number_of_row_at(LAST_BLOCK + 1, 0) returns a row of block 3"]
fn t5_counterexample_from_block_past_last_block_wraps() {
    let mut table = Table::new(model_schema(false, false));
    let mut builder = table.builder();
    builder.push_row(make_key(3, 0), 0, 0);
    table.merge(builder.finish());
    assert_eq!(table.block_number_of_row_at(LAST_BLOCK + 1, 0), None);
}

// ---------------------------------------------------------------------------
// merge.rs: first_hash_mismatch.
// ---------------------------------------------------------------------------

fn hash_of(seed: u8) -> [u8; 32] {
    [seed; 32]
}

fn blocks_table(blocks: &BTreeMap<u64, Option<u8>>) -> Table {
    let mut table = Table::new(evm::blocks_schema());
    let mut builder = table.builder();
    for (number, hash) in blocks {
        evm::push_observed_block(
            &mut builder,
            *number,
            hash.map(hash_of).as_ref().map(|h| &h[..]),
            None,
        );
    }
    table.merge(builder.finish());
    table
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// M1: first_hash_mismatch reports the lowest block at or above
    /// `from_block` that both tables hold a hash for, where they differ.
    #[test]
    fn m1_first_hash_mismatch_is_the_lowest_differing_block(
        stored in proptest::collection::btree_map(0u64..10, proptest::option::of(0u8..3), 0..10),
        incoming in proptest::collection::btree_map(0u64..10, proptest::option::of(0u8..3), 0..10),
        from_block in 0u64..11,
    ) {
        let expected = incoming.iter().find_map(|(number, received)| {
            let (received, stored) = ((*received)?, (*stored.get(number)?)?);
            (*number >= from_block && received != stored).then_some((*number, stored, received))
        });
        let observed = first_hash_mismatch(&blocks_table(&stored), &blocks_table(&incoming), from_block, Ecosystem::Evm)
            .map(|mismatch| (mismatch.block_number, mismatch.stored_hash, mismatch.received_hash));
        let expected = expected.map(|(number, stored, received)| {
            (
                i64::try_from(number).unwrap(),
                Ecosystem::Evm.hash_text(&hash_of(stored)),
                Ecosystem::Evm.hash_text(&hash_of(received)),
            )
        });
        prop_assert_eq!(observed, expected);
    }
}

// ---------------------------------------------------------------------------
// page.rs: covered ranges, registering blocks, the page's own conflict.
// ---------------------------------------------------------------------------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// P1: `covered` stays sorted, disjoint and non-adjacent, and covers
    /// exactly the union of the ranges added.
    #[test]
    fn p1_covered_ranges_are_a_canonical_union(
        ranges in proptest::collection::vec((0u64..30, 0u64..30), 0..10),
    ) {
        let mut page = PageData::new(Ecosystem::Svm);
        let mut expected = [false; 31];
        for (from, to) in &ranges {
            page.add_covered(*from, *to);
            for slot in *from..*to {
                expected[usize::try_from(slot).unwrap()] = true;
            }
        }
        for window in page.covered.windows(2) {
            prop_assert!(window[0].1 < window[1].0, "{:?}", page.covered);
        }
        for (from, to) in &page.covered {
            prop_assert!(from < to);
        }
        let observed: Vec<bool> = (0..31u64)
            .map(|slot| page.covered.iter().any(|(from, to)| *from <= slot && slot < *to))
            .collect();
        prop_assert_eq!(observed, expected.to_vec());
    }

    /// P2: registering_blocks stays ascending and unique through
    /// add_registering_blocks and append.
    #[test]
    fn p2_registering_blocks_are_ascending_and_unique(
        first in proptest::collection::vec(0u64..20, 0..10),
        second in proptest::collection::vec(0u64..20, 0..10),
    ) {
        let mut page = PageData::new(Ecosystem::Evm);
        page.add_registering_blocks(first.iter().copied());
        let mut other = PageData::new(Ecosystem::Evm);
        other.add_registering_blocks(second.iter().copied());
        page.append(other);
        let mut expected: Vec<u64> = first.iter().chain(&second).copied().collect();
        expected.sort_unstable();
        expected.dedup();
        prop_assert_eq!(page.registering_blocks, expected);
    }

    /// P3: with one row per `add_blocks` call, the page's conflict is the
    /// lowest block it was handed two different hashes for (the first hash
    /// seen is what later ones compare against).
    #[test]
    fn p3_page_conflict_is_the_lowest_block_with_two_hashes(
        observations in proptest::collection::vec((0u64..6, proptest::option::of(0u8..3)), 0..12),
    ) {
        let mut page = PageData::new(Ecosystem::Evm);
        let mut first_hash: BTreeMap<u64, u8> = BTreeMap::new();
        let mut conflicts: Vec<u64> = Vec::new();
        for (number, hash) in &observations {
            let mut builder = page.blocks.builder();
            evm::push_observed_block(&mut builder, *number, hash.map(hash_of).as_ref().map(|h| &h[..]), None);
            page.add_blocks(builder.finish());
            if let Some(hash) = hash {
                match first_hash.get(number) {
                    Some(first) if first != hash => conflicts.push(*number),
                    Some(_) => {}
                    None => {
                        first_hash.insert(*number, *hash);
                    }
                }
            }
        }
        prop_assert_eq!(
            page.conflict.map(|conflict| conflict.block_number),
            conflicts.into_iter().min().map(|number| i64::try_from(number).unwrap())
        );
    }
}

/// P3 counterexample: two hashes for one block inside ONE `add_blocks` chunk
/// are folded by `ChunkBuilder::finish` (first wins) before the conflict
/// check runs, so the page never records the conflict. `fill_block_page` in
/// `sources/evm_rpc/enrich.rs` pushes every log-reported hash of a block into
/// one chunk precisely so that such a disagreement is caught.
#[test]
#[ignore = "counterexample: two hashes for block 5 in one add_blocks chunk record no page conflict"]
fn p3_counterexample_two_hashes_in_one_chunk_are_folded_silently() {
    let mut page = PageData::new(Ecosystem::Evm);
    let mut builder = page.blocks.builder();
    evm::push_observed_block(&mut builder, 5, Some(&hash_of(0xaa)), None);
    evm::push_observed_block(&mut builder, 5, Some(&hash_of(0xbb)), None);
    page.add_blocks(builder.finish());
    assert_eq!(page.conflict.map(|conflict| conflict.block_number), Some(5));
}
