//! Solana HyperSync's Arrow layout 2, the compact form of a response: one zstd
//! frame around the usual frame, each table an Arrow IPC stream, and these
//! columns as bytes or numbers instead of text:
//!
//! - addresses, blockhashes and signatures: their 32 or 64 bytes, also in lists
//! - token balances: `UInt64`
//! - `instruction_address`: nine little-endian `u16`, each index + 1, unused
//!   places 0
//! - `token_state`: not_a_token 0, opened 1, closed 2, persisted 3
//! - `version`: the number, or 255 for legacy
//!
//! `hypersync-client-solana` 0.2 reads only the text columns. The release that
//! reads these too makes everything below `read_ipc_stream` redundant.

use std::io::Read;

use anyhow::{Context, Result, anyhow, ensure};
use arrow::array::{Array, ArrowPrimitiveType, AsArray, RecordBatch};
use arrow::buffer::Buffer;
use arrow::datatypes::{Int64Type, UInt8Type, UInt32Type, UInt64Type};
use hypersync_client_solana::simple_types::{
    AccountActivity, Address, Block, InstructionCall, Log, LogKind, Reward, TokenState, Transaction,
};

/// Largest body a response may decompress to. Real ones stay well below; this
/// stops a broken one from taking all memory.
const MAX_DECOMPRESSED_BYTES: u64 = 1 << 30;

const LEGACY_VERSION: u8 = 255;

pub(super) fn decompress(body: &[u8]) -> Result<Buffer> {
    decompress_up_to(body, MAX_DECOMPRESSED_BYTES)
}

fn decompress_up_to(body: &[u8], limit: u64) -> Result<Buffer> {
    let too_large = || anyhow!("response decompresses to more than {limit} bytes");
    let announced = zstd::zstd_safe::get_frame_content_size(body)
        .map_err(|_| anyhow!("response is not zstd"))?
        .unwrap_or(0);
    ensure!(announced <= limit, too_large());
    let mut out = Vec::with_capacity(usize::try_from(announced)?);
    zstd::stream::read::Decoder::with_buffer(body)
        .context("open zstd frame")?
        .take(limit + 1)
        .read_to_end(&mut out)
        .context("decompress response")?;
    ensure!(out.len() as u64 <= limit, too_large());
    Ok(Buffer::from_vec(out))
}

/// The batches of an Arrow IPC stream, laid over `stream` without copying.
pub(super) fn read_ipc_stream(stream: &Buffer) -> Result<Vec<RecordBatch>> {
    let mut rest = stream.clone();
    let mut decoder = arrow::ipc::reader::StreamDecoder::new();
    let mut batches = Vec::new();
    while !rest.is_empty() {
        batches.extend(decoder.decode(&mut rest).context("read IPC stream")?);
    }
    decoder.finish().context("IPC stream ends early")?;
    Ok(batches)
}

type Column<T> = Result<Vec<Option<T>>>;

fn numbers<T: ArrowPrimitiveType>(column: &dyn Array) -> Column<T::Native> {
    let column = column.as_primitive_opt::<T>().context("wrong type")?;
    Ok(column.iter().collect())
}

fn booleans(column: &dyn Array) -> Column<bool> {
    Ok(column
        .as_boolean_opt()
        .context("wrong type")?
        .iter()
        .collect())
}

fn text(column: &dyn Array) -> Column<String> {
    let column = column.as_string_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| v.map(str::to_owned)).collect())
}

fn data(column: &dyn Array) -> Column<Vec<u8>> {
    let column = column.as_binary_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| v.map(<[u8]>::to_vec)).collect())
}

fn prefixes(column: &dyn Array) -> Column<Vec<u8>> {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    Ok(column.iter().map(|v| v.map(<[u8]>::to_vec)).collect())
}

fn ids<T: From<[u8; N]>, const N: usize>(column: &dyn Array) -> Column<T> {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    column
        .iter()
        .map(|v| v.map(|v| Ok(T::from(<[u8; N]>::try_from(v)?))).transpose())
        .collect()
}

/// Lists whose entries `read` decodes. A null entry is an error: positions in
/// these lists have a meaning.
fn lists<T>(column: &dyn Array, read: impl Fn(&dyn Array) -> Column<T>) -> Column<Vec<T>> {
    column
        .as_list_opt::<i32>()
        .context("wrong type")?
        .iter()
        .map(|entries| {
            entries
                .map(|entries| {
                    read(&entries)?
                        .into_iter()
                        .collect::<Option<Vec<T>>>()
                        .context("null entry in a list")
                })
                .transpose()
        })
        .collect()
}

fn id_lists<T: From<[u8; N]>, const N: usize>(column: &dyn Array) -> Column<Vec<T>> {
    lists(column, ids::<T, N>)
}

fn index_lists(column: &dyn Array) -> Column<Vec<u32>> {
    lists(column, numbers::<UInt32Type>)
}

fn instruction_addresses(column: &dyn Array) -> Column<Vec<u32>> {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    let unpack = |packed: &[u8]| {
        packed
            .as_chunks()
            .0
            .iter()
            .map(|place| u32::from(u16::from_le_bytes(*place)))
            .take_while(|place| *place != 0)
            .map(|place| place - 1)
            .collect()
    };
    Ok(column.iter().map(|v| v.map(unpack)).collect())
}

fn versions(column: &dyn Array) -> Column<String> {
    let name = |code| match code {
        LEGACY_VERSION => "legacy".to_owned(),
        number => number.to_string(),
    };
    let codes = numbers::<UInt8Type>(column)?;
    Ok(codes.into_iter().map(|code| code.map(name)).collect())
}

fn token_states(column: &dyn Array) -> Column<TokenState> {
    let state = |code| {
        Ok(match code {
            0 => TokenState::NotAToken,
            1 => TokenState::Opened,
            2 => TokenState::Closed,
            3 => TokenState::Persisted,
            other => return Err(anyhow!("unknown code {other}")),
        })
    };
    let codes = numbers::<UInt8Type>(column)?;
    codes
        .into_iter()
        .map(|code| code.map(state).transpose())
        .collect()
}

/// Kinds this version doesn't know read as `Other`, as they do from text.
fn log_kinds(column: &dyn Array) -> Column<LogKind> {
    let column = column.as_string_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| v.map(LogKind::from_stored)).collect())
}

/// Defines a table's reader from the row type's fields, which carry the names
/// of the columns. A column the query didn't select leaves its field `None`.
macro_rules! table_reader {
    ($reader:ident -> $row:ty { $($field:ident: $read:expr),* $(,)? }) => {
        pub(super) fn $reader(batch: &RecordBatch) -> Result<Vec<$row>> {
            let mut rows = vec![<$row>::default(); batch.num_rows()];
            $(
                if let Some(column) = batch.column_by_name(stringify!($field)) {
                    let values = $read(column)
                        .with_context(|| concat!("column ", stringify!($field)))?;
                    for (row, value) in rows.iter_mut().zip(values) {
                        row.$field = value;
                    }
                }
            )*
            Ok(rows)
        }
    };
}

table_reader!(blocks -> Block {
    slot: numbers::<UInt64Type>,
    blockhash: ids,
    parent_slot: numbers::<UInt64Type>,
    parent_blockhash: ids,
    block_time: numbers::<Int64Type>,
    block_height: numbers::<UInt64Type>,
});

table_reader!(transactions -> Transaction {
    slot: numbers::<UInt64Type>,
    transaction_index: numbers::<UInt32Type>,
    transaction_id: ids,
    signatures: id_lists,
    fee_payer: ids,
    success: booleans,
    err: text,
    fee: numbers::<UInt64Type>,
    compute_units_consumed: numbers::<UInt64Type>,
    account_keys: id_lists,
    recent_blockhash: ids,
    version: versions,
    loaded_addresses_writable: id_lists,
    loaded_addresses_readonly: id_lists,
    has_dropped_log_messages: booleans,
});

table_reader!(instruction_calls -> InstructionCall {
    slot: numbers::<UInt64Type>,
    transaction_index: numbers::<UInt32Type>,
    instruction_address: instruction_addresses,
    executing_account: ids,
    executing_account_index: numbers::<UInt32Type>,
    account_arguments: id_lists,
    account_index_arguments: index_lists,
    data: data,
    d1: prefixes,
    d2: prefixes,
    d4: prefixes,
    d8: prefixes,
    a0: ids,
    a1: ids,
    a2: ids,
    a3: ids,
    a4: ids,
    a5: ids,
    a6: ids,
    a7: ids,
    a8: ids,
    a9: ids,
    is_inner: booleans,
    tx_success: booleans,
    error: text,
    compute_units_consumed: numbers::<UInt64Type>,
});

table_reader!(logs -> Log {
    slot: numbers::<UInt64Type>,
    transaction_index: numbers::<UInt32Type>,
    instruction_address: instruction_addresses,
    program_id: ids,
    kind: log_kinds,
    message: text,
});

table_reader!(account_activity -> AccountActivity {
    slot: numbers::<UInt64Type>,
    transaction_index: numbers::<UInt32Type>,
    transaction_id: ids,
    account_index: numbers::<UInt32Type>,
    account: ids,
    pre_balance: numbers::<UInt64Type>,
    post_balance: numbers::<UInt64Type>,
    is_signer: booleans,
    is_writable: booleans,
    is_fee_payer: booleans,
    from_lookup_table: booleans,
    mint: ids,
    pre_owner: ids,
    post_owner: ids,
    token_decimals: numbers::<UInt8Type>,
    pre_token_balance: numbers::<UInt64Type>,
    post_token_balance: numbers::<UInt64Type>,
    pre_program_id: ids,
    post_program_id: ids,
    token_state: token_states,
});

table_reader!(rewards -> Reward {
    slot: numbers::<UInt64Type>,
    pubkey: ids::<Address, 32>,
    lamports: numbers::<Int64Type>,
    post_balance: numbers::<UInt64Type>,
    reward_type: text,
    commission: numbers::<UInt8Type>,
});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decompression_is_limited() {
        let body = zstd::encode_all(&[7u8; 1000][..], 1).unwrap();
        let sized = zstd::bulk::compress(&[7u8; 1000], 1).unwrap();
        let results: Vec<_> = [
            decompress_up_to(&body, 1000),
            decompress_up_to(&body, 999),
            decompress_up_to(&sized, 999),
            decompress_up_to(b"plain", 999),
        ]
        .into_iter()
        .map(|result| result.map(|b| b.len()).map_err(|e| e.to_string()))
        .collect();
        assert_eq!(
            results,
            vec![
                Ok(1000),
                Err("response decompresses to more than 999 bytes".to_string()),
                Err("response decompresses to more than 999 bytes".to_string()),
                Err("response is not zstd".to_string()),
            ]
        );
    }
}
