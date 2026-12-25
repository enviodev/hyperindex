/// The items of a chain a handler thread runs, saved before it starts on them.
/// An orderly end of the process deletes it, so one that a start finds, past what
/// the chain has committed, had the process killed around it. It stays for a
/// chain on hold, whose block gets one more start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RunningBatch {
    pub(crate) chain_id: i64,
    pub(crate) from_block: i64,
    pub(crate) to_block: i64,
    /// Items the batch could take at most.
    pub(crate) item_limit: i64,
    /// Processes in a row that ran the block with nothing beside it: 0 for more
    /// than a block.
    pub(crate) starts_on_its_own: i32,
}
