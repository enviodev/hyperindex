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

use anyhow::{Context, Result, bail};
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
struct Frame<'a> {
    body: &'a Buffer,
    position: usize,
}

impl Frame<'_> {
    fn take(&mut self, length: usize, what: &str) -> Result<std::ops::Range<usize>> {
        let end = self
            .position
            .checked_add(length)
            .filter(|end| *end <= self.body.len())
            .with_context(|| format!("truncated {what}"))?;
        let range = self.position..end;
        self.position = end;
        Ok(range)
    }

    fn u32(&mut self, what: &str) -> Result<usize> {
        let range = self.take(4, what)?;
        Ok(u32::from_le_bytes(self.body[range].try_into()?) as usize)
    }

    fn u64(&mut self, what: &str) -> Result<u64> {
        let range = self.take(8, what)?;
        Ok(u64::from_le_bytes(self.body[range].try_into()?))
    }
}

fn decode_body(body: &Buffer, layout: Layout) -> Result<SvmResponse> {
    let mut response = match layout {
        Layout::One => decode_frame(body, layout),
        Layout::Two => decode_frame(&layout2::decompress(body)?, layout),
    }?;
    response.response_bytes = body.len();
    Ok(response)
}

fn decode_frame(body: &Buffer, layout: Layout) -> Result<SvmResponse> {
    let mut frame = Frame { body, position: 0 };
    let next_slot = frame.u64("next slot")?;
    let guard_length = frame.u32("rollback guard length")?;
    let rollback_guard = match guard_length {
        0 => None,
        length => {
            let range = frame.take(length, "rollback guard")?;
            Some(serde_json::from_slice(&body[range]).context("parse rollback guard")?)
        }
    };
    let table_count = frame.u32("table count")?;
    let mut tables = Vec::with_capacity(table_count.min(16));
    for _ in 0..table_count {
        let name_length = frame.u32("table name length")?;
        let name_range = frame.take(name_length, "table name")?;
        let name = std::str::from_utf8(&body[name_range])
            .context("invalid table name")?
            .to_string();
        let file_length = usize::try_from(frame.u64("IPC length")?).context("IPC length")?;
        let file_range = frame.take(file_length, "IPC data")?;
        let file = body.slice_with_length(file_range.start, file_range.len());
        let batches = match layout {
            Layout::One => read_ipc_file(&file),
            Layout::Two => layout2::read_ipc_stream(&file),
        }
        .with_context(|| format!("read {name} table"))?;
        tables.push((name, batches));
    }
    Ok(SvmResponse {
        layout,
        next_slot,
        rollback_guard,
        response_bytes: body.len(),
        tables,
    })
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
        let rows = |response: &SvmResponse| {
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
        assert_eq!(rows(&new), rows(&old));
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
        let response = decode_frame(&body, Layout::One).unwrap();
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
                decode_frame(&Buffer::from_slice_ref(body), Layout::One)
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
}
