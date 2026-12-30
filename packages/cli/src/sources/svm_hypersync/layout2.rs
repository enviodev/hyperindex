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
//! `hypersync-client-solana` reads only the text columns up to 0.3 and only these
//! from 0.4, so while servers may send either, these are read here.

use std::io::{BufRead, BufReader, Read};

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

/// Unzips a response piece by piece, so that it is never held whole.
pub(super) struct Unzip<'a> {
    unzipped: BufReader<zstd::stream::read::Decoder<'a, &'a [u8]>>,
    /// Bytes that may still be read before the response counts as broken.
    left: u64,
    limit: u64,
}

impl<'a> Unzip<'a> {
    pub(super) fn open(body: &'a [u8]) -> Result<Self> {
        Self::up_to(body, MAX_DECOMPRESSED_BYTES)
    }

    fn up_to(body: &'a [u8], limit: u64) -> Result<Self> {
        let announced = zstd::zstd_safe::get_frame_content_size(body)
            .map_err(|_| anyhow!("response is not zstd"))?;
        ensure!(announced.unwrap_or(0) <= limit, too_large(limit));
        let unzipped = zstd::stream::read::Decoder::with_buffer(body).context("open zstd frame")?;
        Ok(Self {
            unzipped: BufReader::new(unzipped),
            left: limit,
            limit,
        })
    }

    /// Whether everything was read. An error if the zstd frame was cut short.
    pub(super) fn at_end(&mut self) -> Result<bool> {
        let next = self.unzipped.fill_buf().context("decompress response")?;
        Ok(next.is_empty())
    }

    pub(super) fn take(&mut self, length: usize, what: &str) -> Result<Buffer> {
        self.left = self
            .left
            .checked_sub(length as u64)
            .ok_or_else(|| too_large(self.limit))
            .with_context(|| format!("read {what}"))?;
        let mut out = Vec::with_capacity(length);
        self.unzipped
            .by_ref()
            .take(length as u64)
            .read_to_end(&mut out)
            .context("decompress response")?;
        ensure!(out.len() == length, "truncated {what}");
        Ok(Buffer::from_vec(out))
    }
}

fn too_large(limit: u64) -> anyhow::Error {
    anyhow!("response decompresses to more than {limit} bytes")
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

/// A column's values, read one by one as the rows are filled.
macro_rules! column {
    ($t:ty) => { Result<impl Iterator<Item = Result<Option<$t>>>> };
}

fn numbers<T: ArrowPrimitiveType>(column: &dyn Array) -> column!(T::Native) {
    let column = column.as_primitive_opt::<T>().context("wrong type")?;
    Ok(column.iter().map(Ok))
}

fn booleans(column: &dyn Array) -> column!(bool) {
    let column = column.as_boolean_opt().context("wrong type")?;
    Ok(column.iter().map(Ok))
}

fn text(column: &dyn Array) -> column!(String) {
    let column = column.as_string_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| Ok(v.map(str::to_owned))))
}

fn data(column: &dyn Array) -> column!(Vec<u8>) {
    let column = column.as_binary_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| Ok(v.map(<[u8]>::to_vec))))
}

fn prefixes(column: &dyn Array) -> column!(Vec<u8>) {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    Ok(column.iter().map(|v| Ok(v.map(<[u8]>::to_vec))))
}

fn ids<T: From<[u8; N]>, const N: usize>(column: &dyn Array) -> column!(T) {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    Ok(column
        .iter()
        .map(|v| v.map(|v| Ok(T::from(<[u8; N]>::try_from(v)?))).transpose()))
}

/// Lists whose entries `read` decodes, given the entries of all rows. A null
/// entry is an error: positions in these lists have a meaning.
fn lists<'a, T, Entries>(
    column: &'a dyn Array,
    read: impl Fn(&'a dyn Array) -> Result<Entries>,
) -> column!(Vec<T>)
where
    Entries: Iterator<Item = Result<Option<T>>>,
{
    let column = column.as_list_opt::<i32>().context("wrong type")?;
    let offsets = column.value_offsets();
    let mut entries = read(column.values())?;
    let mut position = 0;
    Ok(offsets
        .array_windows()
        .enumerate()
        .map(move |(row, [start, end])| {
            if column.is_null(row) {
                return Ok(None);
            }
            let (start, end) = (usize::try_from(*start)?, usize::try_from(*end)?);
            // Entries of null rows, or from before a sliced column's first row.
            if start > position {
                entries.nth(start - position - 1);
            }
            position = end;
            let mut list = Vec::with_capacity(end - start);
            for entry in entries.by_ref().take(end - start) {
                list.push(entry?.context("null entry in a list")?);
            }
            Ok(Some(list))
        }))
}

fn id_lists<T: From<[u8; N]>, const N: usize>(column: &dyn Array) -> column!(Vec<T>) {
    lists(column, ids::<T, N>)
}

fn index_lists(column: &dyn Array) -> column!(Vec<u32>) {
    lists(column, numbers::<UInt32Type>)
}

fn instruction_addresses(column: &dyn Array) -> column!(Vec<u32>) {
    let column = column.as_fixed_size_binary_opt().context("wrong type")?;
    let unpack = |packed: &[u8]| {
        let places = packed.as_chunks().0.iter();
        let places = places.map(|place| u32::from(u16::from_le_bytes(*place)));
        let mut path = Vec::with_capacity(places.len());
        path.extend(
            places
                .take_while(|place| *place != 0)
                .map(|place| place - 1),
        );
        path
    };
    Ok(column.iter().map(move |v| Ok(v.map(unpack))))
}

fn versions(column: &dyn Array) -> column!(String) {
    let name = |code| match code {
        LEGACY_VERSION => "legacy".to_owned(),
        number => number.to_string(),
    };
    Ok(numbers::<UInt8Type>(column)?.map(move |code| Ok(code?.map(name))))
}

fn token_states(column: &dyn Array) -> column!(TokenState) {
    let state = |code| {
        Ok(match code {
            0 => TokenState::NotAToken,
            1 => TokenState::Opened,
            2 => TokenState::Closed,
            3 => TokenState::Persisted,
            other => return Err(anyhow!("unknown code {other}")),
        })
    };
    Ok(numbers::<UInt8Type>(column)?.map(move |code| code?.map(state).transpose()))
}

/// Kinds this version doesn't know read as `Other`, as they do from text.
fn log_kinds(column: &dyn Array) -> column!(LogKind) {
    let column = column.as_string_opt::<i32>().context("wrong type")?;
    Ok(column.iter().map(|v| Ok(v.map(LogKind::from_stored))))
}

/// Defines a table's reader from the row type's fields, which carry the names
/// of the columns. A column the query didn't select leaves its field `None`.
macro_rules! table_reader {
    ($reader:ident -> $row:ty { $($field:ident: $read:expr),* $(,)? }) => {
        pub(super) fn $reader(batch: &RecordBatch) -> Result<Vec<$row>> {
            let mut rows = vec![<$row>::default(); batch.num_rows()];
            $(
                if let Some(column) = batch.column_by_name(stringify!($field)) {
                    let mut fill = || {
                        for (row, value) in rows.iter_mut().zip($read(column)?) {
                            row.$field = value?;
                        }
                        anyhow::Ok(())
                    };
                    fill().context(concat!("column ", stringify!($field)))?;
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
        let read = |body: &[u8], limit| Unzip::up_to(body, limit)?.take(1000, "all");
        let results: Vec<_> = [
            read(&body, 1000),
            read(&body, 999),
            read(&sized, 999),
            read(b"plain", 999),
        ]
        .into_iter()
        .map(|result| {
            result
                .map(|b| b.len())
                .map_err(|e| e.root_cause().to_string())
        })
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
