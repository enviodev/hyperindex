//! Executable checks of what a change set relies on without a type to
//! enforce it: a per-chain entity's changes come with their chain (`A1`),
//! and at most one change per id and checkpoint reaches it (`A3`).

use std::sync::Arc;

use super::test_support::{Change, change_set};
use super::{ChangeSet, Projection, layout};
use crate::storage::columnar::{Arena, ColumnSpec};
use crate::storage::schema::{ChainIdColumn, Entity, Field, FieldType};

fn entity(per_chain: bool) -> Arc<Entity> {
    Arc::new(Entity {
        index: 0,
        name: "Account".to_string(),
        history_table: "envio_history_Account".to_string(),
        fields: vec![
            Field {
                is_primary_key: true,
                ..Field::new("id", FieldType::String)
            },
            Field::new("owner", FieldType::String),
        ],
        chain_id: per_chain.then(|| ChainIdColumn {
            pg_column: "chainId".to_string(),
            ch_column: "chainId".to_string(),
        }),
        postgres: true,
        clickhouse: None,
        composite_indexes: vec![],
        derived_from: vec![],
        internal: false,
        description: None,
    })
}

/// A1: a change set is made exactly when the entity is per-chain and the
/// scope names a chain, or neither. Exhaustive over both.
#[test]
fn a_change_set_names_a_chain_exactly_for_a_per_chain_entity() {
    let mut observed = Vec::new();
    for per_chain in [false, true] {
        for chain_id in [None, Some(1)] {
            let entity = entity(per_chain);
            let (names, kinds) = layout(&entity);
            let specs: Vec<ColumnSpec> =
                kinds.iter().map(|kind| ColumnSpec::Scalar(*kind)).collect();
            let mut rows = Arena::new_filled(0, &specs);
            rows.seal_unlent(&names).unwrap();
            let made = ChangeSet::new(entity, chain_id, true, rows).is_ok();
            observed.push(((per_chain, chain_id.is_some()), made));
        }
    }
    assert_eq!(
        observed,
        vec![
            ((false, false), true),
            ((false, true), false),
            ((true, false), false),
            ((true, true), true),
        ]
    );
}

/// A3: two changes of one id at one checkpoint. JavaScript never stages them
/// (`packages/envio/src/processing/Change.res:30`: a later change of the same
/// block replaces the earlier one), and nothing on the Rust side detects
/// them: both become history rows, which share the history table's primary
/// key (id, checkpoint), so the history insert would fail on a duplicate key.
#[test]
#[ignore = "counterexample: two changes of id `a` at checkpoint 5 project to two history rows with one key"]
fn one_change_per_id_and_checkpoint_reaches_history() {
    let changes = change_set(
        entity(false),
        None,
        true,
        &[
            Change::Set(&[Some("a"), Some("first")], 5),
            Change::Set(&[Some("a"), Some("second")], 5),
        ],
    );
    assert_eq!(
        changes.project(None),
        Projection {
            sets: vec![1],
            history_sets: vec![1],
            backfill: vec![1],
            ..Projection::default()
        }
    );
}
