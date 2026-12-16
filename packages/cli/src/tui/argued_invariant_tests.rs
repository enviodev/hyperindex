//! Executable check of the progress bar's arithmetic, which `render` casts
//! on the strength of an argument in a comment. `A1` names the invariant in
//! the audit report.

use proptest::prelude::*;

use super::{ColorLevel, Palette, bar, fraction};
use crate::tui::state::{Chain, Progress};

fn chain(start: i64, to: i64, progress_block: i64, buffer_block: i64, progress: Progress) -> Chain {
    Chain {
        chain_id: "1".to_string(),
        name: None,
        events_processed: 0.,
        progress_block,
        buffer_block,
        to_block: to,
        start_block: start,
        end_block: None,
        powered_by_hyper_sync: true,
        progress,
        latest_fetched_block_number: buffer_block,
        known_height: to,
        rate_limit_time_ms: 0.,
        rate_limit_reset_in_ms: None,
    }
}

fn progress(kind: u8) -> Progress {
    match kind {
        0 => Progress::SearchingForEvents,
        1 => Progress::Syncing {
            first_event_block: 0,
            latest_processed_block: 0,
        },
        _ => Progress::Synced {
            first_event_block: 0,
            latest_processed_block: 0,
            caught_up_at: 0.,
        },
    }
}

/// The bar's (lit, buffered, width) as drawn: without colour it is `lit`
/// one-cell spans, then one span of `buffered - lit` cells, then one of
/// `width - buffered`. `bar` itself would panic on a subtraction below zero.
fn drawn(chain: &Chain, width: usize) -> (usize, usize, usize) {
    let spans = bar(
        chain,
        width,
        Palette {
            level: ColorLevel::None,
        },
    );
    let cells = |index: usize| spans[index].content.chars().count();
    let lit = spans.len() - 2;
    let buffered = lit + cells(lit);
    (lit, buffered, buffered + cells(lit + 1))
}

/// A block value, raw: `from_metrics` clamps into `[start, to]`, but the bar
/// must hold for anything, so the draw reaches past both ends. Kept within
/// 2^61 so `block - start` can't overflow, which no chain's numbers approach.
fn block() -> impl Strategy<Value = i64> {
    prop_oneof![-4i64..24, -(1i64 << 61)..(1i64 << 61)]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    /// A1: `fraction` lies in [0, 1] and the bar's cells satisfy
    /// lit <= buffered <= width, for every chain state and every width,
    /// narrow ones included.
    #[test]
    fn bar_cells_stay_ordered_inside_the_width(
        start in block(),
        to in block(),
        progress_block in block(),
        buffer_block in block(),
        kind in 0u8..3,
        width in prop_oneof![0usize..4, 0usize..300],
    ) {
        let chain = chain(start, to, progress_block, buffer_block, progress(kind));
        for block in [progress_block, buffer_block] {
            let f = fraction(&chain, block);
            prop_assert!((0.0..=1.0).contains(&f), "fraction {f}");
        }
        let (lit, buffered, total) = drawn(&chain, width);
        prop_assert!(lit <= buffered && buffered <= width && total == width);
    }
}

/// A1 exhaustively over a small domain: every start, end, two blocks and
/// progress kind in -2..6, at widths 0..=6.
#[test]
fn bar_cells_stay_ordered_exhaustively() {
    for start in -2..6 {
        for to in -2..6 {
            for progress_block in -2..6 {
                for buffer_block in -2..6 {
                    for kind in 0..3 {
                        let chain = chain(start, to, progress_block, buffer_block, progress(kind));
                        for width in 0..=6 {
                            let (lit, buffered, total) = drawn(&chain, width);
                            assert!(
                                lit <= buffered && buffered <= width && total == width,
                                "{chain:?} at {width}"
                            );
                        }
                    }
                }
            }
        }
    }
}
