//! What a `where` asks of the transaction and the block a log is in. Neither
//! is part of the log, so a page keeps every log that may still match and
//! these are checked once the rows are joined, before the log is decoded.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value};
use strum::VariantArray;

use crate::ecosystems::evm::fields::{EvmBlockField, EvmTxField};
use crate::ecosystems::evm::param_filter::parse_field_filter;
use crate::ecosystems::word_filter::ValueFilter;

/// Fields of one row, all of which must match.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RowFilter<F>(pub(crate) Vec<(F, ValueFilter)>);

impl<F> Default for RowFilter<F> {
    fn default() -> Self {
        RowFilter(Vec::new())
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct JoinedFilter {
    /// Kept apart from `transaction`: the log itself has it, so no transaction
    /// is fetched for it.
    pub(crate) transaction_index: Option<ValueFilter>,
    pub(crate) transaction: RowFilter<EvmTxField>,
    /// Never names `number`, which is the registration's start block.
    pub(crate) block: RowFilter<EvmBlockField>,
}

/// The ABI type a filter's values are read as, `None` for a field no filter
/// can test.
fn transaction_field_type(field: EvmTxField) -> Option<&'static str> {
    use EvmTxField::*;
    Some(match field {
        TransactionIndex | Gas | GasPrice | MaxPriorityFeePerGas | MaxFeePerGas
        | CumulativeGasUsed | EffectiveGasPrice | GasUsed | Nonce | Value | V | R | S | Status
        | YParity | MaxFeePerBlobGas | Type | L1Fee | L1GasPrice | L1GasUsed | GasUsedForL1 => {
            "uint256"
        }
        Hash | Root => "bytes32",
        From | To | ContractAddress => "address",
        Input | LogsBloom => "bytes",
        BlobVersionedHashes | L1FeeScalar | AccessList | AuthorizationList => return None,
    })
}

fn block_field_type(field: EvmBlockField) -> Option<&'static str> {
    use EvmBlockField::*;
    Some(match field {
        Number | Timestamp | Nonce | Difficulty | TotalDifficulty | Size | GasLimit | GasUsed
        | BaseFeePerGas | BlobGasUsed | ExcessBlobGas | L1BlockNumber | SendCount => "uint256",
        Hash
        | ParentHash
        | Sha3Uncles
        | TransactionsRoot
        | StateRoot
        | ReceiptsRoot
        | ParentBeaconBlockRoot
        | WithdrawalsRoot
        | SendRoot
        | MixHash => "bytes32",
        Miner => "address",
        LogsBloom | ExtraData => "bytes",
        Uncles => return None,
    })
}

/// A row's filters by field, leaving out those that match anything.
fn parse_row_filter<F: Copy>(
    row: &str,
    given: &Value,
    fields: &[F],
    name: impl Fn(F) -> &'static str,
    abi_type: impl Fn(F) -> Option<&'static str>,
) -> Result<RowFilter<F>> {
    let given = given
        .as_object()
        .with_context(|| format!("Expected `{row}` to be an object of the {row}'s fields"))?;
    let mut filters = Vec::new();
    for (key, value) in given {
        let Some(field) = fields.iter().copied().find(|field| name(*field) == key) else {
            let valid: Vec<&str> = fields
                .iter()
                .copied()
                .filter(|field| abi_type(*field).is_some())
                .map(&name)
                .collect();
            bail!(
                "A {row} has no field \"{key}\". The fields it can be filtered by: {}",
                valid.join(", ")
            );
        };
        let Some(abi_type) = abi_type(field) else {
            bail!(
                "The {row} field \"{key}\" can't be filtered by. Check it in the handler instead"
            );
        };
        let filter = parse_field_filter(abi_type, value)
            .with_context(|| format!("The filter of the {row} field \"{key}\" can't be used"))?;
        filters.extend(filter.map(|filter| (field, filter)));
    }
    Ok(RowFilter(filters))
}

impl JoinedFilter {
    /// Reads the `transaction` and `block` of an EVM `where`.
    pub(crate) fn parse(chain_where: &Map<String, Value>) -> Result<Self> {
        let mut transaction = match chain_where.get("transaction") {
            None => RowFilter::default(),
            Some(given) => parse_row_filter(
                "transaction",
                given,
                EvmTxField::VARIANTS,
                EvmTxField::name,
                transaction_field_type,
            )?,
        };
        let transaction_index = transaction
            .0
            .iter()
            .position(|(field, _)| *field == EvmTxField::TransactionIndex)
            .map(|position| transaction.0.remove(position).1);
        let block = match chain_where.get("block") {
            None => RowFilter::default(),
            Some(given) => {
                let mut given = given.clone();
                if let Some(given) = given.as_object_mut() {
                    given.remove("number");
                }
                parse_row_filter(
                    "block",
                    &given,
                    EvmBlockField::VARIANTS,
                    EvmBlockField::name,
                    block_field_type,
                )?
            }
        };
        Ok(JoinedFilter {
            transaction_index,
            transaction,
            block,
        })
    }
}

/// Reads the block an event starts at from the `{ _gte }` a `where`'s `block`
/// gives under `key`, the ecosystem's name for a block's number.
pub(crate) fn parse_start_block(
    block: &Value,
    key: &str,
    on_block_method: &str,
) -> Result<Option<i64>> {
    let Some(range) = block.get(key) else {
        return Ok(None);
    };
    let takes = || format!("`block.{key}` takes only `_gte`, the block the handler starts at");
    let range = range.as_object().with_context(|| {
        format!(
            "{}, e.g. {{ block: {{ {key}: {{ _gte: 100 }} }} }}",
            takes()
        )
    })?;
    if let Some(operator) = range.keys().find(|operator| *operator != "_gte") {
        bail!(
            "{}, not \"{operator}\". Compare the block in the handler instead, or use \
             `indexer.{on_block_method}`, which takes `_lte` and `_every`",
            takes()
        );
    }
    let Some(start) = range.get("_gte") else {
        return Ok(None);
    };
    let start = start.as_i64();
    ensure!(
        start.is_some_and(|start| start >= 0),
        "{}, and it must be a whole number from 0",
        takes()
    );
    Ok(start)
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
            let parsed =
                JoinedFilter::parse(json!({ "transaction": transaction }).as_object().unwrap());
            parsed.unwrap().transaction.0[0].1.matches_bytes(cell)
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
    fn a_filter_keeps_the_log_s_own_fields_from_being_fetched() {
        let given = json!({
            "transaction": {"transactionIndex": {"_lt": 3}, "from": [], "gas": 21000},
            "block": {"number": {"_gte": 5}},
        });
        let filter = JoinedFilter::parse(given.as_object().unwrap()).unwrap();
        assert_eq!(
            (
                filter
                    .transaction_index
                    .map(|filter| [2, 3].map(|index| filter.matches_u64(index))),
                filter
                    .transaction
                    .0
                    .iter()
                    .map(|(field, _)| *field)
                    .collect::<Vec<_>>(),
                filter.block,
            ),
            (
                Some([true, false]),
                vec![EvmTxField::Gas],
                RowFilter::default()
            )
        );
    }
}
