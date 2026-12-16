//! Invariants of the indexer loop's own bookkeeping that run without a
//! JavaScript thread. The loop itself (`Indexer`, `Host`) needs a napi `Env`
//! to be built, so its scheduling invariants are argued in
//! `crate::final_c_invariant_tests`, with the file:line each rests on.

use proptest::prelude::*;

use super::{FetchStall, progressed_to_js};
use crate::js_number::chain_id_from_js;
use crate::processing::batch::ChainAfterBatch;
use crate::processing::host::ProgressedChain;

#[derive(Debug, Clone, Copy)]
enum StallOp {
    Mark,
    Settle,
    Read,
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// X1: the fetch-stall metric is the total length of the intervals from
    /// the first `mark` of an open stall to the `settle` that closes it, plus
    /// the open interval when read (`indexer.rs` FetchStall: "A mark while
    /// one is open keeps the first"), against a reference that keeps the
    /// intervals as a list. Times are integral milliseconds, so the sums are
    /// exact in f64.
    #[test]
    fn x1_fetch_stall_seconds_sum_the_intervals_from_first_mark_to_settle(
        ops in prop::collection::vec(
            (prop_oneof![Just(StallOp::Mark), Just(StallOp::Settle), Just(StallOp::Read)], 0u16..1_000),
            0..40,
        ),
    ) {
        let mut stall = FetchStall::default();
        let mut closed: Vec<(f64, f64)> = Vec::new();
        let mut open: Option<f64> = None;
        let mut now = 0.;
        let mut readings = Vec::new();
        let mut expected = Vec::new();
        for (op, step) in ops {
            now += f64::from(step);
            match op {
                StallOp::Mark => {
                    stall.mark(now);
                    open.get_or_insert(now);
                }
                StallOp::Settle => {
                    stall.settle(now);
                    if let Some(since) = open.take() {
                        closed.push((since, now));
                    }
                }
                StallOp::Read => {
                    readings.push(stall.seconds(now));
                    let millis: f64 = closed.iter().map(|(from, to)| to - from).sum::<f64>()
                        + open.map_or(0., |since| now - since);
                    expected.push(millis / 1000.);
                }
            }
        }
        // The reference sums milliseconds and divides once; the metric divides
        // each interval. Compared to a microsecond.
        let close = readings
            .iter()
            .zip(&expected)
            .all(|(reading, expected)| (reading - expected).abs() < 1e-6);
        prop_assert!(close, "{readings:?} vs {expected:?}");
    }

    /// X2: the progress handed to JavaScript (`indexer.rs` progressed_to_js,
    /// `host.rs` ProgressedChain) carries every field of the batch's progress
    /// verbatim, and its chain id reads back as the same chain for every id
    /// config.yaml accepts (a safe integer, `js_number.rs` chain_id_from_js).
    #[test]
    fn x2_progressed_chain_carries_the_batch_progress_verbatim(
        chain_id in 0u64..(1 << 53),
        batch_size: u32,
        progress_block_number: i64,
        progress_block_time: Option<i64>,
        source_block_number: i64,
        total_events_processed in 0f64..1e15,
        at_head: bool,
    ) {
        let after = ChainAfterBatch {
            chain_id,
            batch_size,
            progress_block_number,
            progress_block_time,
            source_block_number,
            total_events_processed,
            is_progress_at_head_when_batch_created: at_head,
        };
        let ProgressedChain {
            chain_id: js_chain_id,
            batch_size: js_batch_size,
            progress_block_number: js_progress,
            progress_block_time: js_time,
            source_block_number: js_source,
            total_events_processed: js_events,
        } = progressed_to_js(&after);
        prop_assert_eq!(
            (
                chain_id_from_js(js_chain_id).ok(),
                js_batch_size,
                js_progress,
                js_time,
                js_source,
                js_events.to_bits(),
            ),
            (
                Some(chain_id),
                batch_size,
                progress_block_number,
                progress_block_time,
                source_block_number,
                total_events_processed.to_bits(),
            )
        );
    }
}
