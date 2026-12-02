//! The fetch loop: what to fetch next, from which source, and what a response
//! changes. May import every layer below it; none of them may import fetching.

pub(crate) mod fetch_state;
pub(crate) mod js;
pub(crate) mod source_manager;
