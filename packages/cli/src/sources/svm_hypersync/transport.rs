//! Solana HyperSync's query and height endpoints. The query goes as JSON and
//! the response comes framed:
//!
//! ```text
//! [next_slot: u64 LE][guard_len: u32 LE][guard: JSON, guard_len bytes]
//! [num_tables: u32 LE]
//! per table: [name_len: u32 LE][name: UTF-8][ipc_len: u64 LE][Arrow IPC file]
//! ```
//!
//! `guard_len` is 0 when the server has no in-memory window to report. Each
//! table's IPC file is read in place in the body. A query also offers to take
//! the compact `layout2`; the response's own header says which one it is in.
//!
//! A layout 2 body, once unzipped, is one or more such bundles back to back
//! until the end of the data. Each covers the complete slots from the previous
//! one's `next_slot` (the query's `from_slot` for the first) up to its own, and
//! a table missing from one has no rows there. They are read as one response.

use anyhow::{Context, Result, bail, ensure};
use arrow::array::RecordBatch;
use arrow::buffer::Buffer;
use hypersync_client::RateLimitInfo;
use hypersync_solana_net_types::RollbackGuard;
use hypersync_solana_net_types::query::SolanaQuery;
use reqwest::Method;

use super::layout2;
use crate::hypersync_http::{HttpClient, Reply, classify_reply, read_body, read_ipc_file};

const LAYOUT_HEADER: &str = "x-hypersync-arrow-layout";

/// How a response's columns are encoded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Layout {
    /// The column types of `hypersync-solana-schema`, uncompressed.
    One,
    /// See `layout2`.
    Two,
}

type TableReader<T> = fn(&RecordBatch) -> Result<Vec<T>>;

impl Layout {
    /// Whichever of a table's two readers fits this layout.
    pub(super) fn reader<T>(self, one: TableReader<T>, two: TableReader<T>) -> TableReader<T> {
        match self {
            Layout::One => one,
            Layout::Two => two,
        }
    }
}

pub(super) struct SvmResponse {
    pub(super) layout: Layout,
    pub(super) next_slot: u64,
    pub(super) rollback_guard: Option<RollbackGuard>,
    pub(super) response_bytes: usize,
    pub(super) tables: Vec<(String, Vec<RecordBatch>)>,
}

impl SvmResponse {
    pub(super) fn table(&self, name: &str) -> &[RecordBatch] {
        self.tables
            .iter()
            .find(|(table, _)| table == name)
            .map_or(&[], |(_, batches)| batches.as_slice())
    }
}

pub(super) enum QueryOutcome {
    Response(SvmResponse),
    RateLimited(RateLimitInfo),
}

pub(super) async fn height(http: &HttpClient) -> Result<u64> {
    let text = http
        .get(&["height"])
        .await
        .context("get height")?
        .text()
        .await
        .context("read height response")?;
    text.trim()
        .parse()
        .with_context(|| format!("parse height '{}'", text.trim()))
}

pub(super) async fn query(http: &HttpClient, query: &SolanaQuery) -> Result<QueryOutcome> {
    let response = http
        .request(Method::POST, &["query", "arrow"])?
        .header(LAYOUT_HEADER, "2")
        .json(query)
        .send()
        .await
        .context("execute http req")?;
    match classify_reply(response).await? {
        Reply::Success(response) => {
            // A server that doesn't know layout 2, or can't use it for these
            // rows, answers in layout 1.
            let layout = match response.headers().get(LAYOUT_HEADER) {
                Some(value) if value == "2" => Layout::Two,
                _ => Layout::One,
            };
            let body = read_body(response).await?;
            Ok(QueryOutcome::Response(
                decode_body(&body, layout).context("decode arrow response")?,
            ))
        }
        Reply::RateLimited(info) => Ok(QueryOutcome::RateLimited(info)),
        Reply::PayloadTooLarge => bail!("http response status code 413 Payload Too Large"),
    }
}

/// Reads the frame's fields in order, each checked to lie inside the body.
enum Frame<'a> {
    /// Fields and tables stay where they are in the body.
    InPlace { body: &'a Buffer, position: usize },
    /// Every table gets memory of its own, free again once it is dropped.
    Zipped(layout2::Unzip<'a>),
}

impl Frame<'_> {
    fn take(&mut self, length: usize, what: &str) -> Result<Buffer> {
        match self {
            Frame::InPlace { body, position } => {
                let start = *position;
                let end = start
                    .checked_add(length)
                    .filter(|end| *end <= body.len())
                    .with_context(|| format!("truncated {what}"))?;
                *position = end;
                Ok(body.slice_with_length(start, length))
            }
            Frame::Zipped(unzip) => unzip.take(length, what),
        }
    }

    fn u32(&mut self, what: &str) -> Result<usize> {
        let bytes = self.take(4, what)?;
        Ok(u32::from_le_bytes(bytes.as_slice().try_into()?) as usize)
    }

    fn u64(&mut self, what: &str) -> Result<u64> {
        let bytes = self.take(8, what)?;
        Ok(u64::from_le_bytes(bytes.as_slice().try_into()?))
    }
}

fn decode_body(body: &Buffer, layout: Layout) -> Result<SvmResponse> {
    let mut response = SvmResponse {
        layout,
        next_slot: 0,
        rollback_guard: None,
        response_bytes: body.len(),
        tables: Vec::new(),
    };
    match layout {
        Layout::One => read_bundle(&mut Frame::InPlace { body, position: 0 }, &mut response)?,
        Layout::Two => {
            let mut frame = Frame::Zipped(layout2::Unzip::open(body)?);
            loop {
                read_bundle(&mut frame, &mut response)?;
                if let Frame::Zipped(unzip) = &mut frame
                    && unzip.at_end()?
                {
                    break;
                }
            }
        }
    }
    Ok(response)
}

/// Adds the next bundle to what the ones before it hold.
fn read_bundle(frame: &mut Frame, response: &mut SvmResponse) -> Result<()> {
    let next_slot = frame.u64("next slot")?;
    ensure!(
        next_slot >= response.next_slot,
        "next slot goes back from {} to {next_slot}",
        response.next_slot
    );
    response.next_slot = next_slot;
    let guard_length = frame.u32("rollback guard length")?;
    let guard = frame.take(guard_length, "rollback guard")?;
    if !guard.is_empty() {
        let guard = serde_json::from_slice(&guard).context("parse rollback guard")?;
        response.rollback_guard = Some(guard);
    }
    for _ in 0..frame.u32("table count")? {
        let name_length = frame.u32("table name length")?;
        let name = frame.take(name_length, "table name")?;
        let name = std::str::from_utf8(&name).context("invalid table name")?;
        let file_length = usize::try_from(frame.u64("IPC length")?).context("IPC length")?;
        let file = frame.take(file_length, "IPC data")?;
        let batches = match response.layout {
            Layout::One => read_ipc_file(&file),
            Layout::Two => layout2::read_ipc_stream(&file),
        }
        .with_context(|| format!("read {name} table"))?;
        match response.tables.iter_mut().find(|(table, _)| table == name) {
            Some((_, earlier)) => earlier.extend(batches),
            None => response.tables.push((name.to_string(), batches)),
        }
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod test_support {
    use arrow::array::RecordBatch;

    /// A response framed the way Solana HyperSync frames one, every table's
    /// buffers ZSTD compressed.
    pub(crate) fn frame(next_slot: u64, tables: &[(&str, &RecordBatch)]) -> Vec<u8> {
        let tables: Vec<(&str, Vec<u8>)> = tables
            .iter()
            .map(|(name, batch)| {
                let options = arrow::ipc::writer::IpcWriteOptions::default()
                    .try_with_compression(Some(arrow::ipc::CompressionType::ZSTD))
                    .unwrap();
                let mut file = Vec::new();
                let mut writer = arrow::ipc::writer::FileWriter::try_new_with_options(
                    &mut file,
                    &batch.schema(),
                    options,
                )
                .unwrap();
                writer.write(batch).unwrap();
                writer.finish().unwrap();
                drop(writer);
                (*name, file)
            })
            .collect();
        crate::sources::testing::mock_hypersync_server::svm_frame(next_slot, &tables)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use arrow::array::UInt64Array;

    use super::*;
    use crate::hypersync_http::HttpVersion;
    use crate::sources::testing::mock_http;

    /// One response encoded twice by the server: real rows from two sources
    /// and an empty rewards table.
    const LAYOUT_1: &[u8] = include_bytes!("fixtures/layout1.bin");
    const LAYOUT_2: &[u8] = include_bytes!("fixtures/layout2.bin");

    /// The layout a query to a server answering with `page` offered to take,
    /// and what it read.
    async fn ask(
        page: &'static [u8],
        layout: Option<&'static str>,
    ) -> (Option<String>, SvmResponse) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = mock_http::read_request(&mut stream, &mut Vec::new())
                .await
                .unwrap()
                .unwrap();
            let headers: Vec<_> = layout.map(|v| (LAYOUT_HEADER, v)).into_iter().collect();
            mock_http::write_response(&mut stream, 200, &headers, page)
                .await
                .unwrap();
            request
                .head
                .lines()
                .filter_map(|line| line.split_once(": "))
                .find(|(name, _)| name.eq_ignore_ascii_case(LAYOUT_HEADER))
                .map(|(_, value)| value.to_string())
        });
        let http = HttpClient::new(
            &url,
            None,
            "test".into(),
            HttpVersion::Http1,
            std::time::Duration::from_secs(10),
        )
        .unwrap();
        let QueryOutcome::Response(response) = query(&http, &SolanaQuery::default()).await.unwrap()
        else {
            panic!("the server answered with a page");
        };
        (server.await.unwrap(), response)
    }

    /// An older server answers the same query without the header, in layout 1.
    #[tokio::test]
    async fn both_layouts_read_as_the_same_rows() {
        let rows = |response: SvmResponse| {
            let rows = super::super::decode_rows(response).unwrap();
            assert!(!rows.transactions.is_empty() && !rows.account_activity.is_empty());
            (
                (rows.next_slot, rows.blocks, rows.transactions),
                (rows.instruction_calls, rows.logs),
                (rows.account_activity, rows.rewards),
            )
        };
        let (offered_old, old) = ask(LAYOUT_1, None).await;
        let (offered_new, new) = ask(LAYOUT_2, Some("2")).await;
        assert_eq!(
            [offered_old.as_deref(), offered_new.as_deref()],
            [Some("2"), Some("2")]
        );
        assert_eq!([old.layout, new.layout], [Layout::One, Layout::Two]);
        assert_eq!(
            [old.response_bytes, new.response_bytes],
            [LAYOUT_1.len(), LAYOUT_2.len()]
        );
        assert_eq!(rows(new), rows(old));
    }

    fn blocks(slots: std::ops::Range<u64>) -> RecordBatch {
        RecordBatch::try_from_iter([(
            "slot",
            Arc::new(UInt64Array::from_iter_values(slots)) as arrow::array::ArrayRef,
        )])
        .unwrap()
    }

    #[test]
    fn a_frame_reads_back_its_tables() {
        let body = Buffer::from_vec(test_support::frame(
            11,
            &[("blocks", &blocks(0..3)), ("logs", &blocks(5..6))],
        ));
        let response = decode_body(&body, Layout::One).unwrap();
        assert_eq!(
            (
                response.next_slot,
                response.table("blocks").to_vec(),
                response.table("logs").to_vec(),
                response.table("rewards").len(),
            ),
            (11, vec![blocks(0..3)], vec![blocks(5..6)], 0)
        );
    }

    #[test]
    fn a_truncated_frame_is_an_error() {
        let valid = test_support::frame(11, &[("blocks", &blocks(0..3))]);
        let errors: Vec<String> = [
            &valid[..6],
            &valid[..14],
            &valid[..20],
            &valid[..valid.len() - 1],
        ]
        .into_iter()
        .map(|body| {
            format!(
                "{:#}",
                decode_body(&Buffer::from_slice_ref(body), Layout::One)
                    .err()
                    .unwrap()
            )
        })
        .collect();
        assert_eq!(
            errors,
            vec![
                "truncated next slot".to_string(),
                "truncated table count".to_string(),
                "truncated table name".to_string(),
                "truncated IPC data".to_string(),
            ]
        );
    }

    /// Layout 2 data before its zstd frame: one bundle holding the fixture's
    /// tables that `keep` names.
    fn bundle(next_slot: u64, guard: Option<u64>, keep: impl Fn(&str) -> bool) -> Vec<u8> {
        let fixture = Buffer::from_vec(zstd::decode_all(LAYOUT_2).unwrap());
        let mut frame = Frame::InPlace {
            body: &fixture,
            position: 12, // after next_slot and a guard length of 0
        };
        let mut tables = Vec::new();
        for _ in 0..frame.u32("table count").unwrap() {
            let name_length = frame.u32("name length").unwrap();
            let name = frame.take(name_length, "name").unwrap().to_vec();
            let name = String::from_utf8(name).unwrap();
            let length = usize::try_from(frame.u64("IPC length").unwrap()).unwrap();
            let stream = frame.take(length, "IPC data").unwrap().to_vec();
            if keep(&name) {
                tables.push((name, stream));
            }
        }
        let tables: Vec<_> = tables
            .iter()
            .map(|(name, stream)| (name.as_str(), stream.clone()))
            .collect();
        let mut out = crate::sources::testing::mock_hypersync_server::svm_frame(next_slot, &tables);
        if let Some(slot) = guard {
            let hash = "11111111111111111111111111111111";
            let guard = serde_json::to_vec(&serde_json::json!({
                "slot_number": slot,
                "timestamp": 0,
                "blockhash": hash,
                "first_slot_number": 0,
                "first_previous_blockhash": hash,
            }))
            .unwrap();
            out[8..12].copy_from_slice(&u32::try_from(guard.len()).unwrap().to_le_bytes());
            out.splice(12..12, guard);
        }
        out
    }

    /// One zstd frame as a streaming server writes it: no size announced, and
    /// flushed after each part. Also returns the length at each flush.
    fn streamed(parts: &[Vec<u8>]) -> (Vec<u8>, Vec<usize>) {
        use std::io::Write;
        let mut encoder = zstd::stream::Encoder::new(Vec::new(), 1).unwrap();
        let mut flushed = Vec::new();
        for part in parts {
            encoder.write_all(part).unwrap();
            encoder.flush().unwrap();
            flushed.push(encoder.get_ref().len());
        }
        let body = encoder.finish().unwrap();
        assert!(matches!(
            zstd::zstd_safe::get_frame_content_size(&body),
            Ok(None)
        ));
        (body, flushed)
    }

    #[test]
    fn bundles_in_one_layout_2_response_are_read_as_one() {
        let parts = [
            bundle(10, Some(1), |_| true),
            bundle(20, Some(2), |name| name != "logs"),
            // Slots without rows, and no guard: the earlier one still holds.
            bundle(30, None, |_| false),
            bundle(30, None, |_| true),
        ];
        let once = super::super::decode_rows(
            decode_body(&Buffer::from_slice_ref(LAYOUT_2), Layout::Two).unwrap(),
        )
        .unwrap();
        for body in [
            zstd::bulk::compress(&parts.concat(), 1).unwrap(),
            streamed(&parts).0,
        ] {
            let response = decode_body(&Buffer::from_slice_ref(&body), Layout::Two).unwrap();
            // Counting reads a table by name, which must find every bundle's rows.
            let mut names: Vec<_> = response.tables.iter().map(|(name, _)| name).collect();
            names.sort();
            names.dedup();
            assert_eq!(names.len(), response.tables.len());
            let rows = super::super::decode_rows(response).unwrap();
            assert_eq!(
                (
                    (rows.next_slot, rows.response_bytes),
                    rows.rollback_guard.map(|guard| guard.slot_number),
                    (rows.blocks, rows.transactions, rows.instruction_calls),
                    (rows.logs, rows.account_activity, rows.rewards),
                ),
                (
                    (30, body.len()),
                    Some(2),
                    (
                        vec![once.blocks.clone(); 3].concat(),
                        vec![once.transactions.clone(); 3].concat(),
                        vec![once.instruction_calls.clone(); 3].concat(),
                    ),
                    (
                        vec![once.logs.clone(); 2].concat(),
                        vec![once.account_activity.clone(); 3].concat(),
                        vec![once.rewards.clone(); 3].concat(),
                    ),
                )
            );
        }
    }

    /// Every way to end early or go wrong is an error, never a partial response.
    #[test]
    fn incomplete_or_inconsistent_bundles_are_errors() {
        let error = |body: &[u8]| {
            let result = decode_body(&Buffer::from_slice_ref(body), Layout::Two);
            format!("{:#}", result.err().expect("read as whole"))
        };
        let zip = |data: &[u8]| zstd::encode_all(data, 1).unwrap();
        let first = bundle(10, Some(1), |name| name == "blocks");
        let second = bundle(20, Some(2), |name| name == "blocks");
        let both = [&first[..], &second].concat();

        assert_eq!(error(&zip(&[])), "truncated next slot");
        for cut in first.len() + 1..both.len() {
            let error = error(&zip(&both[..cut]));
            assert!(error.contains("truncated"), "cut at {cut}: {error}");
        }
        assert_eq!(
            error(&zip(&[&both[..], b"xyz"].concat())),
            "truncated next slot"
        );
        assert_eq!(
            error(&zip(&[&second[..], &first].concat())),
            "next slot goes back from 20 to 10"
        );

        // Whole bundles, but the zstd frame has not ended.
        let (body, flushed) = streamed(&[first, second]);
        for cut in flushed {
            assert!(error(&body[..cut]).contains("decompress"), "cut at {cut}");
        }
    }
}
