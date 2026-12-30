//! What a source call can fail with. A source never throws for one of these;
//! the caller matches on the kind.

use napi_derive::napi;

/// Crosses napi as `{kind, ...fields}`, which is the runtime shape of the
/// ReScript `Source.failure` variant, so nothing decodes it.
#[napi(discriminant = "kind")]
#[derive(Debug, Clone, PartialEq)]
pub enum SourceFailure {
    /// The backend asked to be left alone until its window resets.
    RateLimited { reset_ms: u32 },
    /// The backend instance that answered hasn't reached `block_number` yet.
    BehindHead { block_number: u32 },
    /// Ask again for the same range ending at `to_block`, with no wait.
    NarrowRange {
        to_block: u32,
        attempted_to_block: u32,
    },
    /// Wait, then ask again. Without `backoff_millis` the caller's schedule
    /// decides how long.
    Backoff {
        message: String,
        backoff_millis: Option<u32>,
        cause: Option<String>,
    },
    /// This source can't answer this query, though it isn't broken.
    WrongSourceForQuery { message: String },
    /// This source can never serve the chain's selection.
    Unusable {
        message: String,
        block_number: Option<u32>,
    },
}

/// How a client call failed, before the source says what it means for the
/// caller.
#[derive(Debug)]
pub(crate) enum ClientError {
    RateLimited {
        reset_ms: u64,
    },
    BehindHead {
        block_number: u64,
    },
    /// The response lacked fields the page must carry.
    MissingFields(Vec<String>),
    Other(anyhow::Error),
}

impl SourceFailure {
    /// What the failure says, for an operator reading why a source gave up.
    pub(crate) fn message(&self) -> String {
        match self {
            SourceFailure::RateLimited { reset_ms } => format!("Rate limited for {reset_ms}ms"),
            SourceFailure::BehindHead { block_number } => {
                format!("Hasn't reached block {block_number} yet")
            }
            SourceFailure::NarrowRange { to_block, .. } => {
                format!("Asked for a range ending at block {to_block} instead")
            }
            SourceFailure::Backoff { message, .. }
            | SourceFailure::WrongSourceForQuery { message }
            | SourceFailure::Unusable { message, .. } => message.clone(),
        }
    }
}

impl From<anyhow::Error> for ClientError {
    fn from(error: anyhow::Error) -> Self {
        ClientError::Other(error)
    }
}

/// Retry an error nothing classified, with the caller's schedule.
pub(super) fn backoff(message: String) -> SourceFailure {
    SourceFailure::Backoff {
        message,
        backoff_millis: None,
        cause: None,
    }
}

/// Block numbers cross napi as u32, which the chain buffer's 32-bit block key
/// already bounds them to.
pub(super) fn block_u32(block: impl TryInto<u32>) -> u32 {
    block.try_into().unwrap_or(u32::MAX)
}
