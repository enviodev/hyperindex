//! The transaction and block fields a `where` can filter by, and how their
//! values are written.

use alloy_dyn_abi::DynSolType;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use strum::VariantArray;

use crate::ecosystems::evm::abi_value_type::AbiValueType;
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField};
use crate::ecosystems::field_conditions::{
    FieldDefinition, JoinedRowConditions, ReferencedContracts,
};

pub(crate) type EvmJoinedRowConditions = JoinedRowConditions<EvmTransactionField, EvmBlockField>;

fn number() -> AbiValueType {
    AbiValueType::of_column(DynSolType::Uint(256))
}

fn hash() -> AbiValueType {
    AbiValueType::of_column(DynSolType::FixedBytes(32))
}

fn address() -> AbiValueType {
    AbiValueType::of_column(DynSolType::Address)
}

fn bytes() -> AbiValueType {
    AbiValueType::of_column(DynSolType::Bytes)
}

fn transaction_value_type(field: EvmTransactionField) -> Option<AbiValueType> {
    use EvmTransactionField::*;
    Some(match field {
        TransactionIndex | Gas | GasPrice | MaxPriorityFeePerGas | MaxFeePerGas
        | CumulativeGasUsed | EffectiveGasPrice | GasUsed | Nonce | Value | V | R | S | YParity
        | MaxFeePerBlobGas | Type | L1Fee | L1GasPrice | L1GasUsed | GasUsedForL1 => number(),
        Status => number().up_to(1),
        Hash | Root => hash(),
        From | To | ContractAddress => address(),
        Input | LogsBloom => bytes(),
        BlobVersionedHashes | L1FeeScalar | AccessList | AuthorizationList => return None,
    })
}

fn block_value_type(field: EvmBlockField) -> Option<AbiValueType> {
    use EvmBlockField::*;
    Some(match field {
        Number | Timestamp | Nonce | Difficulty | TotalDifficulty | Size | GasLimit | GasUsed
        | BaseFeePerGas | BlobGasUsed | ExcessBlobGas | L1BlockNumber | SendCount => number(),
        Hash
        | ParentHash
        | Sha3Uncles
        | TransactionsRoot
        | StateRoot
        | ReceiptsRoot
        | ParentBeaconBlockRoot
        | WithdrawalsRoot
        | SendRoot
        | MixHash => hash(),
        Miner => address(),
        LogsBloom | ExtraData => bytes(),

        Uncles => return None,
    })
}

fn parse_joined_row_conditions(
    given: &Value,
    block_range_field: Option<&str>,
    contracts: &mut ReferencedContracts,
) -> Result<EvmJoinedRowConditions> {
    let transaction_fields: Vec<_> = EvmTransactionField::VARIANTS
        .iter()
        .map(|&field| FieldDefinition {
            field,
            name: field.name(),
            value_type: transaction_value_type(field),
        })
        .collect();
    let block_fields: Vec<_> = EvmBlockField::VARIANTS
        .iter()
        .map(|&field| FieldDefinition {
            field,
            name: field.name(),
            value_type: block_value_type(field),
        })
        .collect();
    JoinedRowConditions::parse(
        given,
        &transaction_fields,
        &block_fields,
        block_range_field,
        contracts,
    )
}

/// The `transaction` and `block` of an event's `where`. Its caller reads the
/// block number, as the block the handler starts at.
pub(crate) fn parse_event_conditions(
    given: &Value,
    contracts: &mut ReferencedContracts,
) -> Result<EvmJoinedRowConditions> {
    parse_joined_row_conditions(given, Some(EvmBlockField::Number.name()), contracts)
}

/// The `where` of a transaction handler: `true` or its filter object.
pub(crate) fn parse_transaction_handler_conditions(
    given: &Value,
) -> Result<EvmJoinedRowConditions> {
    use EvmTransactionField::Status;
    let mut given = match given {
        Value::Bool(true) => serde_json::Map::new(),
        Value::Object(given) => given.clone(),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) => {
            bail!("Expected `true`, `false` or an object with `transaction` or `block`")
        }
    };
    if let Some(key) = given
        .keys()
        .find(|key| !["transaction", "block"].contains(&key.as_str()))
    {
        bail!(
            "Unknown field \"{key}\". A filter by the transaction's fields goes under \
             `transaction` and by its block's under `block`"
        );
    }
    if let Some(block) = given.get("block")
        && block.get(EvmBlockField::Number.name()).is_some()
    {
        bail!(
            "`block.number` can't limit a transaction handler yet. It runs from the chain's \
             `start_block`, so set that, or compare the number in the handler"
        );
    }
    // A filter naming no `status` runs on succeeded transactions only, as a
    // reverted transaction emits no events either.
    let transaction = given
        .entry("transaction")
        .or_insert_with(|| Value::Object(serde_json::Map::new()))
        .as_object_mut()
        .context("Expected `transaction` to be an object of the transaction's fields")?;
    transaction
        .entry(Status.name())
        .or_insert_with(|| Value::from(1));
    let mut contracts = ReferencedContracts::default();
    let conditions = parse_joined_row_conditions(&Value::Object(given), None, &mut contracts)?;
    ensure!(
        contracts.names().is_empty(),
        "`chain.<Contract>.addresses` can't filter a transaction handler. List the addresses"
    );
    Ok(JoinedRowConditions {
        // Both outcomes take every transaction, and with them the ones before
        // Byzantium, whose receipts have no status to compare.
        transaction: conditions
            .transaction
            .without_condition_allowing_all(Status, &[0, 1]),
        block: conditions.block,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Each kind of value a field takes, as JavaScript hands it over, against
    /// the cell a source stores.
    #[test]
    fn a_field_is_compared_as_the_value_its_handler_reads() {
        let matches = |transaction: Value, cell: &[u8]| {
            parse_event_conditions(
                &json!({ "transaction": transaction }),
                &mut ReferencedContracts::default(),
            )
            .unwrap()
            .transaction
            .all_hold(|_, allowed| allowed.allow_bytes(cell, |_, _| false))
        };
        assert_eq!(
            [
                // A bigint crosses as decimal text.
                matches(
                    json!({"value": {"_gt": "18446744073709551615"}}),
                    &[1, 0, 0, 0, 0, 0, 0, 0, 0]
                ),
                matches(json!({"value": "0"}), &[]),
                // `v`, `r`, `s` and `yParity` reach a handler as hex.
                matches(json!({"v": "0x1b"}), &[27]),
                matches(json!({"r": ["0x05", "0x1234"]}), &[0x12, 0x34]),
                // A JavaScript number past 32 bits crosses as a float.
                matches(json!({"type": {"_lt": 5e9}}), &[2]),
                matches(
                    json!({"to": "0x7099797000000000000000000000000000000001"}),
                    &[0x70; 20]
                ),
                matches(json!({"input": "0x"}), &[]),
                matches(json!({"input": ["0x12"]}), &[0x12, 0]),
            ],
            [true, true, true, true, true, false, true, false]
        );
    }

    #[test]
    fn a_transaction_handler_runs_on_succeeded_transactions_unless_it_names_an_outcome() {
        let conditions = |given: Value| {
            let conditions = parse_transaction_handler_conditions(&given)
                .unwrap()
                .transaction;
            (
                conditions.is_empty(),
                [0, 1].map(|status| {
                    conditions.all_hold(|_, allowed| allowed.allow_bytes(&[status], |_, _| false))
                }),
            )
        };
        assert_eq!(
            [
                conditions(json!(true)),
                conditions(json!({})),
                conditions(json!({"transaction": {"status": 0}})),
                conditions(json!({"transaction": {"status": [0, 1]}})),
                conditions(json!({"transaction": {"status": {"_gte": 0}}})),
            ],
            [
                (false, [false, true]),
                (false, [false, true]),
                (false, [true, false]),
                (true, [true, true]),
                (true, [true, true]),
            ]
        );
    }
}
