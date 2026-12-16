//! Executable checks of what the test doubles for the sources rely on: the
//! scripted source's ledger settles each call once and names each call
//! uniquely (`T1`, `T2`), the mock servers' HTTP framing reads pipelined
//! requests whole and in order however the bytes arrive (`T3`), a
//! scripted block hash is widened once (`T4`), and the mock HyperSync server
//! records the queries it answers (`T5`).

use std::collections::VecDeque;

use proptest::prelude::*;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

use super::{Ledger, ScriptedStartupHeight};
use crate::sources::testing::mock_http::read_request;
use crate::sources::testing::scripted_source::scripted_block_hash;

#[derive(Clone, Debug)]
enum Op {
    TakeHeight,
    Resolve(i64),
    SetAuto(i64),
    Reject,
    ResolveAt(i64),
    Drop,
    TakeQuery,
    TakeLookup,
    SettleLookups,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => Just(Op::TakeHeight),
        2 => (0i64..100).prop_map(Op::Resolve),
        1 => (0i64..100).prop_map(Op::SetAuto),
        1 => Just(Op::Reject),
        1 => (-1i64..8).prop_map(Op::ResolveAt),
        1 => Just(Op::Drop),
        2 => Just(Op::TakeQuery),
        1 => Just(Op::TakeLookup),
        1 => Just(Op::SettleLookups),
    ]
}

/// A startup answer as (height, whether it fails).
fn startup_height() -> impl Strategy<Value = (Option<i64>, bool)> {
    (prop::option::of(0i64..100), any::<bool>())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    /// T1: every height call is settled at most once, whichever way (an
    /// answer on arrival, `resolveHeight`, an auto height, a rejection, an
    /// answer by index, a dropped run), and once more rejecting settles every
    /// call. A call takes the startup answer first, then the auto height,
    /// then a height answered before it arrived, in order.
    /// T2: every query and lookup id the ledger hands out is new, counting up.
    #[test]
    fn calls_are_settled_once_and_named_uniquely(
        startup in prop::collection::vec(startup_height(), 0..3),
        auto_height in prop::option::of(0i64..100),
        ops in prop::collection::vec(op(), 0..40),
    ) {
        let startup: Vec<ScriptedStartupHeight> = startup
            .into_iter()
            .map(|(height, fails)| ScriptedStartupHeight {
                height,
                failure: fails.then(|| "down".to_string()),
            })
            .collect();
        let mut ledger = Ledger {
            chain_id: 1,
            auto_height,
            startup_heights: startup.clone().into(),
            ..Ledger::default()
        };
        let mut startup: VecDeque<ScriptedStartupHeight> = startup.into();
        let mut auto = auto_height;
        let mut deferred: VecDeque<i64> = VecDeque::new();
        let mut settled: Vec<u32> = Vec::new();
        let mut last_id = 0u32;
        let settle = |settled: &mut Vec<u32>, indices: &[u32]| {
            for index in indices {
                settled[*index as usize] += 1;
            }
        };
        for op in ops {
            match op {
                Op::TakeHeight => {
                    let call = ledger.take_height_call();
                    prop_assert_eq!(call.index as usize, settled.len());
                    let expected = match startup.pop_front() {
                        Some(scripted) => (scripted.height, scripted.failure),
                        None => (auto.or_else(|| deferred.pop_front()), None),
                    };
                    prop_assert_eq!((call.height, call.failure.clone()), expected);
                    settled.push(u32::from(call.height.is_some() || call.failure.is_some()));
                }
                Op::Resolve(height) => {
                    let indices = ledger.resolve_height(height, String::new());
                    if indices.is_empty() {
                        deferred.push_back(height);
                    }
                    settle(&mut settled, &indices);
                }
                Op::SetAuto(height) => {
                    auto = Some(height);
                    deferred.clear();
                    let indices = ledger.set_auto_height(height);
                    settle(&mut settled, &indices);
                }
                Op::Reject => {
                    let indices = ledger.reject_heights();
                    settle(&mut settled, &indices);
                }
                Op::ResolveAt(index) => {
                    let answered = ledger.resolve_height_at(index);
                    let known = usize::try_from(index).is_ok_and(|index| index < settled.len());
                    prop_assert_eq!(answered.is_ok(), known);
                    if answered == Ok(true) {
                        settle(&mut settled, &[u32::try_from(index).unwrap()]);
                    }
                }
                Op::Drop => {
                    let indices = ledger.drop_pending();
                    settle(&mut settled, &indices);
                }
                Op::TakeQuery => {
                    let id = ledger.take_items_query("p".to_string(), 0, None, 0, vec![], 0);
                    prop_assert_eq!(id, last_id + 1);
                    last_id = id;
                }
                Op::TakeLookup => {
                    let id = ledger.take_lookup(vec![1]);
                    prop_assert_eq!(id, last_id + 1);
                    last_id = id;
                }
                Op::SettleLookups => {
                    let _ = ledger.settle_all_lookups("test");
                }
            }
            prop_assert!(settled.iter().all(|count| *count <= 1), "{settled:?}");
        }
        let indices = ledger.reject_heights();
        settle(&mut settled, &indices);
        prop_assert!(settled.iter().all(|count| *count == 1), "{settled:?}");
    }
}

/// A request as a client writes it: method, path, an optional
/// `Content-Length` header in either case, and its body.
fn request() -> impl Strategy<Value = (String, Vec<u8>, bool)> {
    (
        "/[a-z]{0,6}(\\?[a-z]=[0-9]{1,3})?",
        prop::collection::vec(any::<u8>(), 0..40),
        any::<bool>(),
    )
}

fn encode(path: &str, body: &[u8], lowercase: bool) -> Vec<u8> {
    let header = if lowercase {
        "content-length"
    } else {
        "Content-Length"
    };
    let mut bytes = format!(
        "POST {path} HTTP/1.1\r\nHost: x\r\n{header}: {}\r\n\r\n",
        body.len()
    )
    .into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(300))]

    /// T3: requests pipelined on one connection come off it whole and in
    /// order (path and body), however the bytes are cut into writes, and the
    /// peer closing after the last ends the stream.
    #[test]
    fn pipelined_requests_are_read_whole_and_in_order(
        requests in prop::collection::vec(request(), 0..4),
        cuts in prop::collection::vec(1usize..30, 0..10),
    ) {
        let bytes: Vec<u8> = requests
            .iter()
            .flat_map(|(path, body, lowercase)| encode(path, body, *lowercase))
            .collect();
        let read = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async move {
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let address = listener.local_addr().unwrap();
                let writer = tokio::spawn(async move {
                    let mut stream = TcpStream::connect(address).await.unwrap();
                    stream.set_nodelay(true).unwrap();
                    let mut rest = bytes.as_slice();
                    for cut in cuts.into_iter().chain([usize::MAX]) {
                        let (chunk, tail) = rest.split_at(cut.min(rest.len()));
                        stream.write_all(chunk).await.unwrap();
                        stream.flush().await.unwrap();
                        tokio::task::yield_now().await;
                        rest = tail;
                    }
                });
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffered = Vec::new();
                let mut read = Vec::new();
                while let Some(request) = read_request(&mut stream, &mut buffered).await.unwrap() {
                    read.push((request.path, request.body));
                }
                writer.await.unwrap();
                read
            });
        let expected: Vec<(String, Vec<u8>)> =
            requests.into_iter().map(|(path, body, _)| (path, body)).collect();
        prop_assert_eq!(read, expected);
    }

    /// T4: a scripted hash is widened to 32 bytes once: widening it again
    /// changes nothing, and a hash a test writes with 64 or fewer digits comes
    /// out as `0x` and 64 digits ending in the ones it wrote.
    #[test]
    fn a_scripted_hash_is_widened_once(digits in "[0-9a-f]{0,64}", prefixed in any::<bool>()) {
        let written = if prefixed { format!("0x{digits}") } else { digits.clone() };
        let widened = scripted_block_hash(&written);
        prop_assert_eq!(&scripted_block_hash(&widened), &widened);
        prop_assert_eq!(widened.len(), 66);
        prop_assert!(widened.ends_with(&digits) && widened[2..66 - digits.len()].bytes().all(|b| b == b'0'));
    }
}

/// T5: `take_queries` drains "the query bodies received so far". A server
/// answering from a fixed page or body records none, so a test that pins
/// one can't read back what the client sent. Reachable by any test calling
/// `serve_fixed_page` or `serve_fixed_body` and then `take_queries`; none
/// does today (`evm_hypersync/served_page_tests.rs:191`,
/// `fuel_hypersync/served_page_tests.rs:146`,
/// `hypersync_invariant_tests.rs:449` only read the page back).
#[tokio::test]
#[ignore = "counterexample: a query answered from a fixed body is missing from take_queries"]
async fn a_query_answered_from_a_fixed_body_is_recorded() {
    use tokio::io::AsyncReadExt;

    let server = super::super::mock_hypersync_server::MockHyperSyncServer::new(None, None).unwrap();
    server.serve_fixed_body(b"page".to_vec());
    let address = server.url().trim_start_matches("http://").to_string();
    let mut stream = TcpStream::connect(address).await.unwrap();
    stream
        .write_all(&encode("/query/arrow-ipc", b"{\"from_block\":1}", false))
        .await
        .unwrap();
    let mut reply = [0u8; 12];
    stream.read_exact(&mut reply).await.unwrap();
    assert_eq!(
        (&reply, server.take_queries()),
        (b"HTTP/1.1 200", vec!["{\"from_block\":1}".to_string()])
    );
}
