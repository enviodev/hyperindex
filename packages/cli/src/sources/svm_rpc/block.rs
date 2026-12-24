//! A `getBlock` result read into the rows HyperSync answers with, so a page
//! holds the same data whichever source fetched it.

use std::collections::{HashMap, HashSet};

use anyhow::{Context, Result};
use hypersync_client_solana::simple_types::{self as simple, Address, Hash, LogKind};
use serde::Deserialize;
use serde::de::IgnoredAny;

use crate::chain_buffer::selection::svm::BuiltSelection;
use crate::chain_buffer::tables::svm::{
    AccountArguments, InstructionView, SvmTransactionCounts, encode_strings,
};
use crate::sources::svm_page::SourceInstruction;

const VOTE_PROGRAM: &str = "Vote111111111111111111111111111111111111111";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RpcBlock {
    blockhash: Hash,
    previous_blockhash: Hash,
    parent_slot: u64,
    block_height: Option<u64>,
    block_time: Option<i64>,
    /// Absent when the request asked for no transactions.
    transactions: Option<Vec<RpcTransaction>>,
}

#[derive(Deserialize)]
struct RpcTransaction {
    transaction: SignedTransaction,
    meta: Option<TransactionMeta>,
    version: Option<TransactionVersion>,
}

#[derive(Deserialize)]
struct SignedTransaction {
    signatures: Vec<simple::Signature>,
    message: Message,
}

/// `"legacy"` or a number.
#[derive(Deserialize)]
#[serde(untagged)]
enum TransactionVersion {
    Named(String),
    Numbered(u8),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    /// Left as text: most transactions run none of the indexed programs, which
    /// comparing the text already tells.
    account_keys: Vec<String>,
    header: MessageHeader,
    instructions: Vec<CompiledInstruction>,
    recent_blockhash: Hash,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageHeader {
    num_required_signatures: usize,
    num_readonly_signed_accounts: usize,
    num_readonly_unsigned_accounts: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompiledInstruction {
    program_id_index: usize,
    accounts: Vec<usize>,
    /// Base58.
    data: String,
    /// Absent on blocks from before validators recorded it.
    stack_height: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransactionMeta {
    err: Option<IgnoredAny>,
    fee: u64,
    pre_balances: Vec<u64>,
    post_balances: Vec<u64>,
    inner_instructions: Option<Vec<InnerInstructions>>,
    log_messages: Option<Vec<String>>,
    pre_token_balances: Option<Vec<TokenBalance>>,
    post_token_balances: Option<Vec<TokenBalance>>,
    loaded_addresses: Option<LoadedAddresses>,
    compute_units_consumed: Option<u64>,
}

#[derive(Deserialize)]
struct InnerInstructions {
    index: usize,
    instructions: Vec<CompiledInstruction>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenBalance {
    account_index: usize,
    mint: Address,
    owner: Option<Address>,
    ui_token_amount: TokenAmount,
}

#[derive(Deserialize)]
struct TokenAmount {
    amount: String,
    decimals: u8,
}

#[derive(Deserialize, Default)]
struct LoadedAddresses {
    writable: Vec<String>,
    readonly: Vec<String>,
}

/// The transactions of a block some registration may take.
pub(super) struct TransactionQuery {
    built: BuiltSelection,
    /// Base58, as a block spells them.
    programs: HashSet<String>,
}

impl TransactionQuery {
    pub(super) fn new(built: BuiltSelection) -> Self {
        TransactionQuery {
            programs: built
                .instructions
                .iter()
                .map(|selected| selected.instruction.program_id.clone())
                .collect(),
            built,
        }
    }
}

/// A call and the registrations whose filters let it through, by index.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct SelectedCall {
    pub(super) transaction_index: u32,
    pub(super) path: Vec<u32>,
    pub(super) program_id: String,
    /// As `encode_strings` writes them.
    pub(super) accounts: Vec<u8>,
    pub(super) data: Vec<u8>,
    pub(super) registrations: Vec<i64>,
}

impl SelectedCall {
    fn view(&self, slot: u64) -> InstructionView<'_> {
        InstructionView {
            slot,
            transaction_index: self.transaction_index,
            program_id: &self.program_id,
            accounts: AccountArguments::Encoded(&self.accounts),
            data: &self.data,
            is_inner: self.path.len() > 1,
        }
    }
}

/// One block's rows, of its transactions only the ones the query matches.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct BlockRows {
    pub(super) block: simple::Block,
    pub(super) slot: u64,
    pub(super) hash: Hash,
    pub(super) parent_slot: u64,
    pub(super) parent_hash: Hash,
    pub(super) counts: SvmTransactionCounts,
    pub(super) transactions: Vec<simple::Transaction>,
    pub(super) instruction_calls: Vec<SelectedCall>,
    pub(super) logs: Vec<simple::Log>,
    pub(super) account_activity: Vec<simple::AccountActivity>,
}

impl BlockRows {
    /// The calls some of `registrations` may take: the block was read for every
    /// registration of the chain.
    pub(super) fn instructions_for(
        &self,
        registrations: &[i64],
    ) -> impl Iterator<Item = SourceInstruction<'_>> {
        self.instruction_calls
            .iter()
            .filter(|call| {
                call.registrations
                    .iter()
                    .any(|index| registrations.contains(index))
            })
            .map(|call| (call.view(self.slot), call.path.as_slice()))
    }

    pub(super) fn read(
        slot: u64,
        block: RpcBlock,
        query: Option<&TransactionQuery>,
    ) -> Result<Self> {
        let mut rows = BlockRows {
            block: simple::Block {
                slot: Some(slot),
                blockhash: Some(block.blockhash),
                parent_slot: Some(block.parent_slot),
                parent_blockhash: Some(block.previous_blockhash),
                block_time: block.block_time,
                block_height: block.block_height,
            },
            slot,
            hash: block.blockhash,
            parent_slot: block.parent_slot,
            parent_hash: block.previous_blockhash,
            counts: SvmTransactionCounts::default(),
            transactions: Vec::new(),
            instruction_calls: Vec::new(),
            logs: Vec::new(),
            account_activity: Vec::new(),
        };
        let Some(query) = query else {
            return Ok(rows);
        };
        let transactions = block
            .transactions
            .with_context(|| format!("block {slot} came without its transactions"))?;
        // HyperSync stores no votes and numbers the transactions without them.
        let stored = transactions
            .into_iter()
            .filter(|transaction| !transaction.transaction.message.is_vote());
        for (index, transaction) in (0u32..).zip(stored) {
            let meta = transaction.meta.as_ref().with_context(|| {
                format!("a transaction of block {slot} came without its metadata")
            })?;
            rows.counts.total += 1;
            if meta.err.is_some() {
                // Its state changes were rolled back, so no handler sees it.
                rows.counts.failed += 1;
                continue;
            }
            rows.read_transaction(index, &transaction, meta, query)
                .with_context(|| format!("read transaction {index} of block {slot}"))?;
        }
        Ok(rows)
    }

    /// Adds a succeeded transaction with the calls the query selects, or
    /// nothing when it selects none of them.
    fn read_transaction(
        &mut self,
        index: u32,
        transaction: &RpcTransaction,
        meta: &TransactionMeta,
        query: &TransactionQuery,
    ) -> Result<()> {
        let message = &transaction.transaction.message;
        let no_loaded_addresses = LoadedAddresses::default();
        let loaded = meta
            .loaded_addresses
            .as_ref()
            .unwrap_or(&no_loaded_addresses);
        // The list a transaction's account indexes address: its own keys, then
        // the lookup tables' writable and readonly ones.
        let keys: Vec<&String> = message
            .account_keys
            .iter()
            .chain(&loaded.writable)
            .chain(&loaded.readonly)
            .collect();
        if !keys.iter().any(|key| query.programs.contains(*key)) {
            return Ok(());
        }
        let key = |position: usize| {
            keys.get(position)
                .copied()
                .with_context(|| format!("account index {position} is past the account keys"))
        };

        let calls = calls_in_execution_order(message, meta, &keys);
        let mut selected = Vec::new();
        for (path, instruction) in &calls {
            let program = key(instruction.program_id_index)?;
            if !query.programs.contains(program) {
                continue;
            }
            let accounts = instruction
                .accounts
                .iter()
                .map(|position| key(*position))
                .collect::<Result<Vec<_>>>()?;
            let mut call = SelectedCall {
                transaction_index: index,
                path: path.clone(),
                program_id: program.clone(),
                accounts: encode_strings(&accounts)?,
                data: bs58::decode(&instruction.data)
                    .into_vec()
                    .context("instruction data")?,
                registrations: Vec::new(),
            };
            call.registrations = query.built.registrations_selecting(&call.view(self.slot));
            if !call.registrations.is_empty() {
                selected.push(call);
            }
        }
        if selected.is_empty() {
            return Ok(());
        }
        self.instruction_calls.extend(selected);
        let addresses = keys
            .iter()
            .map(|key| address(key))
            .collect::<Result<Vec<_>>>()?;

        if !query.built.transaction_columns.is_empty() {
            let (own_keys, loaded_keys) = addresses.split_at(message.account_keys.len());
            let (writable, readonly) = loaded_keys.split_at(loaded.writable.len());
            self.transactions.push(simple::Transaction {
                slot: Some(self.slot),
                transaction_index: Some(index),
                transaction_id: transaction.transaction.signatures.first().copied(),
                signatures: Some(transaction.transaction.signatures.clone()),
                fee_payer: own_keys.first().copied(),
                success: Some(true),
                fee: Some(meta.fee),
                compute_units_consumed: meta.compute_units_consumed,
                account_keys: Some(own_keys.to_vec()),
                recent_blockhash: Some(message.recent_blockhash),
                version: transaction.version.as_ref().map(|version| match version {
                    TransactionVersion::Named(name) => name.clone(),
                    TransactionVersion::Numbered(number) => number.to_string(),
                }),
                loaded_addresses_writable: Some(writable.to_vec()),
                loaded_addresses_readonly: Some(readonly.to_vec()),
                ..Default::default()
            });
        }
        if !query.built.log_columns.is_empty() {
            let programs: Vec<(&[u32], &str)> = calls
                .iter()
                .filter_map(|(path, instruction)| {
                    let program = key(instruction.program_id_index).ok()?;
                    Some((path.as_slice(), program.as_str()))
                })
                .collect();
            let lines = meta.log_messages.as_deref().unwrap_or_default();
            self.logs
                .extend(attribute_logs(lines, &programs).into_iter().map(
                    |(path, kind, message)| simple::Log {
                        slot: Some(self.slot),
                        transaction_index: Some(index),
                        instruction_address: Some(path.to_vec()),
                        program_id: None,
                        kind: Some(kind),
                        message: Some(message.to_string()),
                    },
                ));
        }
        if !query.built.account_activity_columns.is_empty() {
            let activity = account_activity(message, loaded, meta, &addresses)?;
            self.account_activity
                .extend(activity.into_iter().map(|row| simple::AccountActivity {
                    slot: Some(self.slot),
                    transaction_index: Some(index),
                    ..row
                }));
        }
        Ok(())
    }
}

impl Message {
    /// A transaction running nothing but the vote program.
    fn is_vote(&self) -> bool {
        !self.instructions.is_empty()
            && self.instructions.iter().all(|instruction| {
                self.account_keys
                    .get(instruction.program_id_index)
                    .is_some_and(|program| program == VOTE_PROGRAM)
            })
    }

    /// The header counts the readonly keys at the end of the signers and at
    /// the end of the message's own keys.
    fn is_writable(&self, position: usize, loaded: &LoadedAddresses) -> bool {
        let own_keys = self.account_keys.len();
        let signers = self.header.num_required_signatures;
        if position < signers {
            position + self.header.num_readonly_signed_accounts < signers
        } else if position < own_keys {
            position + self.header.num_readonly_unsigned_accounts < own_keys
        } else {
            position < own_keys + loaded.writable.len()
        }
    }
}

fn address(text: &str) -> Result<Address> {
    text.parse()
        .map_err(|error| anyhow::anyhow!("account key {text:?}: {error}"))
}

/// Every call of a transaction beside its path in the call tree: the outer
/// instruction's index, then the position among its caller's calls at each
/// level down.
fn calls_in_execution_order<'a>(
    message: &'a Message,
    meta: &'a TransactionMeta,
    keys: &[&String],
) -> Vec<(Vec<u32>, &'a CompiledInstruction)> {
    let mut calls = Vec::new();
    let mut inner_invocations = meta
        .log_messages
        .iter()
        .flatten()
        .take_while(|line| *line != LOG_TRUNCATED)
        .filter_map(|line| invocation(line))
        .filter(|(_, depth)| *depth > 1);
    for ((outer, position), instruction) in (0u32..).zip(0usize..).zip(&message.instructions) {
        calls.push((vec![outer], instruction));
        let inner = meta
            .inner_instructions
            .iter()
            .flatten()
            .filter(|inner| inner.index == position)
            .flat_map(|inner| &inner.instructions);
        let mut path = vec![outer];
        for instruction in inner {
            let depth = instruction
                .stack_height
                .or_else(|| {
                    // Blocks of 2023 and before have no `stackHeight`, but the
                    // log says how deep each call ran, in the same order.
                    let program = keys.get(instruction.program_id_index)?;
                    inner_invocations
                        .find(|(invoked, _)| invoked == program)
                        .map(|(_, depth)| depth)
                })
                .unwrap_or(2)
                .max(2);
            // Back at a depth the last call ran at or below, this one is the
            // next sibling of the call there. Deeper, it is its caller's first.
            path.truncate(depth);
            if path.len() == depth {
                if let Some(step) = path.last_mut() {
                    *step += 1;
                }
            } else {
                path.push(0);
            }
            calls.push((path.clone(), instruction));
        }
    }
    calls
}

/// What a provider ends a log with that it cut.
const LOG_TRUNCATED: &str = "Log truncated";

/// The program and the depth of the call that a `Program <id> invoke [<depth>]`
/// line opens.
fn invocation(line: &str) -> Option<(&str, usize)> {
    let (program, depth) = line.strip_prefix("Program ")?.split_once(" invoke [")?;
    Some((program, depth.strip_suffix(']')?.parse().ok()?))
}

/// The lines programs logged, each with the call that logged it. The runtime's
/// own lines only frame them: an `invoke` names the program and the depth of
/// the next call, though a precompile runs without one.
fn attribute_logs<'a, 'b>(
    lines: &'a [String],
    calls: &[(&'b [u32], &str)],
) -> Vec<(&'b [u32], LogKind, &'a str)> {
    let mut logs = Vec::new();
    let mut remaining = calls.iter();
    // The running calls, outermost first; `None` for one no call was found for.
    let mut running: Vec<Option<&'b [u32]>> = Vec::new();
    for line in lines {
        let (kind, message) = if let Some(message) = line.strip_prefix("Program log: ") {
            (LogKind::Log, message)
        } else if let Some(message) = line.strip_prefix("Program data: ") {
            (LogKind::Data, message)
        } else if line == LOG_TRUNCATED {
            // A line after it that still fit may be of a call whose `invoke`
            // didn't.
            break;
        } else if let Some((program, depth)) = invocation(line) {
            let before = remaining.clone();
            let call = remaining
                .find(|(path, invoked)| path.len() == depth && *invoked == program)
                .map(|(path, _)| *path);
            if call.is_none() {
                remaining = before;
            }
            running.truncate(depth.saturating_sub(1));
            running.push(call);
            continue;
        } else {
            let mut words = line.split(' ');
            match (words.next(), words.next(), words.next()) {
                (Some("Program"), Some(_), Some(outcome))
                    if outcome == "success" || outcome.starts_with("failed") =>
                {
                    running.pop();
                    continue;
                }
                (Some("Program"), Some(_), Some("consumed")) => continue,
                _ => (LogKind::Other, line.as_str()),
            }
        };
        if let Some(Some(path)) = running.last() {
            logs.push((*path, kind, message));
        }
    }
    logs
}

/// A row for each account whose lamports the transaction changed, and for each
/// token account it touched. Lamports it left alone are left out.
fn account_activity(
    message: &Message,
    loaded: &LoadedAddresses,
    meta: &TransactionMeta,
    addresses: &[Address],
) -> Result<Vec<simple::AccountActivity>> {
    let pre_tokens = tokens_by_account(meta.pre_token_balances.as_deref());
    let post_tokens = tokens_by_account(meta.post_token_balances.as_deref());
    let amount = |token: Option<&TokenBalance>| {
        token
            .map(|token| {
                let amount = &token.ui_token_amount.amount;
                amount
                    .parse::<u64>()
                    .with_context(|| format!("token amount {amount:?}"))
            })
            .transpose()
    };
    let mut rows = Vec::new();
    for ((index, position), account) in (0u32..).zip(0usize..).zip(addresses) {
        let (Some(pre_balance), Some(post_balance)) = (
            meta.pre_balances.get(position),
            meta.post_balances.get(position),
        ) else {
            anyhow::bail!("account {position} came without its balances");
        };
        let changed = pre_balance != post_balance;
        let pre_token = pre_tokens.get(&position).copied();
        let post_token = post_tokens.get(&position).copied();
        let token = pre_token.or(post_token);
        if !changed && token.is_none() {
            continue;
        }
        rows.push(simple::AccountActivity {
            account_index: Some(index),
            account: Some(*account),
            pre_balance: changed.then_some(*pre_balance),
            post_balance: changed.then_some(*post_balance),
            is_signer: Some(position < message.header.num_required_signatures),
            is_writable: Some(message.is_writable(position, loaded)),
            mint: token.map(|token| token.mint),
            pre_owner: pre_token.and_then(|token| token.owner),
            post_owner: post_token.and_then(|token| token.owner),
            token_decimals: token.map(|token| token.ui_token_amount.decimals),
            pre_token_balance: amount(pre_token)?,
            post_token_balance: amount(post_token)?,
            ..Default::default()
        });
    }
    Ok(rows)
}

fn tokens_by_account(balances: Option<&[TokenBalance]>) -> HashMap<usize, &TokenBalance> {
    balances
        .unwrap_or_default()
        .iter()
        .map(|balance| (balance.account_index, balance))
        .collect()
}
