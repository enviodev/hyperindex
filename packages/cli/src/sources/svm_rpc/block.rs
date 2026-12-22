//! A `getBlock` result read into the rows HyperSync answers with, so a page
//! holds the same data whichever source fetched it.

use std::collections::{HashMap, HashSet};

use anyhow::{Context, Result};
use hypersync_client_solana::simple_types::{self as simple, Address, Hash, LogKind};
use hypersync_solana_net_types::query::InstructionSelection;
use serde::Deserialize;
use serde::de::IgnoredAny;

use crate::chain_buffer::selection::svm::BuiltSelection;
use crate::chain_buffer::tables::svm::SvmTransactionCounts;
use crate::hex::to_hex;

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

/// What a page wants of the transactions of its blocks.
pub(super) struct TransactionQuery<'a> {
    built: &'a BuiltSelection,
    /// Base58, as a block spells them.
    programs: HashSet<String>,
}

impl<'a> TransactionQuery<'a> {
    /// `None` when the page needs no transaction at all, and so only the
    /// blocks' headers.
    pub(super) fn new(built: &'a BuiltSelection, counts_transactions: bool) -> Option<Self> {
        let programs: HashSet<String> = built
            .instruction_selections
            .iter()
            .flat_map(|selection| &selection.executing_account)
            .map(|program| program.to_string())
            .collect();
        (counts_transactions || !programs.is_empty())
            .then_some(TransactionQuery { built, programs })
    }
}

#[derive(Debug, PartialEq)]
/// One block's rows, of its transactions only the ones the query matches.
pub(super) struct BlockRows {
    pub(super) block: simple::Block,
    pub(super) slot: u64,
    pub(super) hash: Hash,
    pub(super) parent_slot: u64,
    pub(super) parent_hash: Hash,
    pub(super) counts: SvmTransactionCounts,
    pub(super) transactions: Vec<simple::Transaction>,
    pub(super) instruction_calls: Vec<simple::InstructionCall>,
    pub(super) logs: Vec<simple::Log>,
    pub(super) account_activity: Vec<simple::AccountActivity>,
}

impl BlockRows {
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
        let key_texts = || {
            message
                .account_keys
                .iter()
                .chain(&loaded.writable)
                .chain(&loaded.readonly)
        };
        if !key_texts().any(|key| query.programs.contains(key)) {
            return Ok(());
        }
        let keys = key_texts()
            .map(|key| {
                key.parse::<Address>()
                    .map_err(|error| anyhow::anyhow!("account key {key:?}: {error}"))
            })
            .collect::<Result<Vec<_>>>()?;
        let key = |position: usize| {
            keys.get(position)
                .copied()
                .with_context(|| format!("account index {position} is past the account keys"))
        };

        let calls = calls_in_execution_order(message, meta);
        let mut selected = Vec::new();
        for (path, instruction) in &calls {
            let program = key(instruction.program_id_index)?;
            if !query
                .built
                .instruction_selections
                .iter()
                .any(|selection| selection.executing_account.contains(&program))
            {
                continue;
            }
            let call = simple::InstructionCall {
                slot: Some(self.slot),
                transaction_index: Some(index),
                instruction_address: Some(path.clone()),
                executing_account: Some(program),
                account_arguments: Some(
                    instruction
                        .accounts
                        .iter()
                        .map(|position| key(*position))
                        .collect::<Result<_>>()?,
                ),
                data: Some(
                    bs58::decode(&instruction.data)
                        .into_vec()
                        .context("instruction data")?,
                ),
                is_inner: Some(path.len() > 1),
                tx_success: Some(true),
                ..Default::default()
            };
            if query
                .built
                .instruction_selections
                .iter()
                .any(|selection| selects(selection, &call))
            {
                selected.push(call);
            }
        }
        if selected.is_empty() {
            return Ok(());
        }
        self.instruction_calls.extend(selected);

        if !query.built.transaction_columns.is_empty() {
            let (own_keys, loaded_keys) = keys.split_at(message.account_keys.len());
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
                    let program = key_texts().nth(instruction.program_id_index)?;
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
            let activity = account_activity(message, loaded, meta, &keys)?;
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

/// The filter HyperSync applies on its side, down to the bytes and accounts
/// the query can name.
fn selects(selection: &InstructionSelection, call: &simple::InstructionCall) -> bool {
    let data = call.data.as_deref().unwrap_or_default();
    let accounts = call.account_arguments.as_deref().unwrap_or_default();
    let starts_with_one_of = |prefixes: &[String], length: usize| {
        prefixes.is_empty()
            || data
                .get(..length)
                .is_some_and(|prefix| prefixes.contains(&to_hex(prefix)))
    };
    let selection_accounts = [
        &selection.a0,
        &selection.a1,
        &selection.a2,
        &selection.a3,
        &selection.a4,
        &selection.a5,
        &selection.a6,
        &selection.a7,
        &selection.a8,
        &selection.a9,
    ];
    call.executing_account
        .is_some_and(|program| selection.executing_account.contains(&program))
        && starts_with_one_of(&selection.d1, 1)
        && starts_with_one_of(&selection.d2, 2)
        && starts_with_one_of(&selection.d4, 4)
        && starts_with_one_of(&selection.d8, 8)
        && selection
            .is_inner
            .is_none_or(|is_inner| Some(is_inner) == call.is_inner)
        && selection_accounts
            .iter()
            .enumerate()
            .all(|(position, wanted)| {
                wanted.is_empty()
                    || accounts
                        .get(position)
                        .is_some_and(|account| wanted.contains(account))
            })
}

/// Every call of a transaction beside its path in the call tree: the outer
/// instruction's index, then the position among its caller's calls at each
/// level down.
fn calls_in_execution_order<'a>(
    message: &'a Message,
    meta: &'a TransactionMeta,
) -> Vec<(Vec<u32>, &'a CompiledInstruction)> {
    let mut calls = Vec::new();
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
            let depth = instruction.stack_height.unwrap_or(2).max(2);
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
        } else {
            let mut words = line.split(' ');
            match (words.next(), words.next(), words.next()) {
                (Some("Program"), Some(program), Some("invoke")) => {
                    let depth = words
                        .next()
                        .and_then(|depth| depth.strip_prefix('[')?.strip_suffix(']')?.parse().ok())
                        .unwrap_or(running.len() + 1);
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
                }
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
    keys: &[Address],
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
    for ((index, position), account) in (0u32..).zip(0usize..).zip(keys) {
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
