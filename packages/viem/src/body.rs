//! A response's body, read as Node's fetch reads it: what viem's own
//! requests get. Node's fetch (undici) undoes each content coding the
//! response lists, leniently: a stream cut short gives what it decoded,
//! trailing bytes fail it, an unknown coding turns decoding off. This client
//! undoes one coding of a stream that decodes whole, where every decoder
//! gives the same bytes; any other body goes to JS as it came, and JS undoes
//! it as Node's fetch does, with Node's zlib (http.js's `decodedResponse`).

use std::io::Read;

/// The most codings Node's fetch undoes in one response.
const MAX_CODINGS: usize = 5;

/// What a response's body reads as.
pub(crate) enum Body {
    /// The text's bytes, a leading byte order mark left out as
    /// `TextDecoder` leaves it out.
    Text(Vec<u8>),
    /// The bytes as they came, with the `Content-Encoding` value that
    /// lists their codings: for JS to undo.
    Encoded(Box<str>, Vec<u8>),
    /// Past `max` bytes: the declared length, or how far it got.
    TooLarge(u64),
    /// The connection failed after the headers: Node's fetch's
    /// "terminated", with why.
    Terminated(String),
}

/// Reads `response`'s body, failing past `max` bytes as viem's
/// `readResponseBody` does: a declared length past it fails before the body
/// is read, a body that grows past it once it does.
pub(crate) async fn read(response: &mut reqwest::Response, max: u64) -> Body {
    // As Node's fetch: a response that can have no body has no coding undone.
    let encoding = if matches!(response.status().as_u16(), 101 | 204 | 205 | 304) {
        None
    } else {
        content_encoding(response.headers())
    };
    // Node's fetch fails a response that lists more codings than it undoes
    // with its headers, before viem reads a byte: JS fails it alike.
    if let Some(encoding) = encoding
        .as_ref()
        .filter(|encoding| encoding.split(',').count() > MAX_CODINGS)
    {
        return Body::Encoded(encoding.as_str().into(), Vec::new());
    }
    if let Some(length) = response.content_length().filter(|&length| length > max) {
        return Body::TooLarge(length);
    }
    let mut bytes =
        Vec::with_capacity(usize::try_from(response.content_length().unwrap_or(0)).unwrap_or(0));
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                bytes.extend_from_slice(&chunk);
                if bytes.len() as u64 > max {
                    return Body::TooLarge(bytes.len() as u64);
                }
            }
            Ok(None) => break,
            Err(error) => return Body::Terminated(error.to_string()),
        }
    }
    let Some(encoding) = encoding else {
        return Body::Text(without_byte_order_mark(bytes));
    };
    match decoded(&encoding, &bytes, max) {
        Some(Decoded::Text(text)) => Body::Text(without_byte_order_mark(text)),
        Some(Decoded::TooLarge(size)) => Body::TooLarge(size),
        None => Body::Encoded(encoding.into_boxed_str(), bytes),
    }
}

/// The `Content-Encoding` header's values, joined as Node's fetch joins a
/// header that comes more than once; `None` where it lists nothing.
fn content_encoding(headers: &reqwest::header::HeaderMap) -> Option<String> {
    let mut joined = String::new();
    for value in headers.get_all(reqwest::header::CONTENT_ENCODING) {
        if !joined.is_empty() {
            joined.push_str(", ");
        }
        // Latin-1, as Node's fetch reads header bytes.
        joined.extend(value.as_bytes().iter().map(|&byte| char::from(byte)));
    }
    (!joined.is_empty()).then_some(joined)
}

fn without_byte_order_mark(mut text: Vec<u8>) -> Vec<u8> {
    if text.starts_with(&[0xef, 0xbb, 0xbf]) {
        text.drain(..3);
    }
    text
}

enum Decoded {
    Text(Vec<u8>),
    TooLarge(u64),
}

/// `bytes` with their one coding undone, where `encoding` is exactly one
/// coding and they hold exactly one stream of it that decodes whole, past
/// which each decoder gives the same bytes; `None` for JS to decode.
fn decoded(encoding: &str, bytes: &[u8], max: u64) -> Option<Decoded> {
    match encoding {
        // A gzip header with flags (a name, a header checksum) is left to
        // zlib, which checks what it holds.
        "gzip" | "x-gzip" if bytes.len() >= 10 && bytes[3] == 0 => {
            whole(flate2::bufread::GzDecoder::new(bytes), max, |decoder| {
                decoder.into_inner().is_empty()
            })
        }
        // As Node's fetch, which picks by the first byte: a zlib stream,
        // else raw deflate.
        "deflate" if bytes.first().is_some_and(|&first| first & 0x0f == 0x08) => {
            whole(flate2::bufread::ZlibDecoder::new(bytes), max, |decoder| {
                decoder.into_inner().is_empty()
            })
        }
        "deflate" if !bytes.is_empty() => whole(
            flate2::bufread::DeflateDecoder::new(bytes),
            max,
            |decoder| decoder.into_inner().is_empty(),
        ),
        "br" => brotli(bytes, max),
        _ => None,
    }
}

/// Reads `decoder` to its end, where `ended` says it read all its input.
fn whole<R: Read>(mut decoder: R, max: u64, ended: impl FnOnce(R) -> bool) -> Option<Decoded> {
    let mut text = Vec::new();
    (&mut decoder)
        .take(max.saturating_add(1))
        .read_to_end(&mut text)
        .ok()?;
    if text.len() as u64 > max {
        return Some(Decoded::TooLarge(text.len() as u64));
    }
    ended(decoder).then_some(Decoded::Text(text))
}

fn brotli(bytes: &[u8], max: u64) -> Option<Decoded> {
    use brotli_decompressor::{BrotliDecompressStream, BrotliResult, BrotliState, StandardAlloc};
    let mut state = BrotliState::new(
        StandardAlloc::default(),
        StandardAlloc::default(),
        StandardAlloc::default(),
    );
    let mut text = Vec::new();
    let mut buffer = vec![0u8; 16 * 1024];
    let (mut available_in, mut input_offset, mut total_out) = (bytes.len(), 0, 0);
    loop {
        let (mut available_out, mut output_offset) = (buffer.len(), 0);
        let result = BrotliDecompressStream(
            &mut available_in,
            &mut input_offset,
            bytes,
            &mut available_out,
            &mut output_offset,
            &mut buffer,
            &mut total_out,
            &mut state,
        );
        text.extend_from_slice(&buffer[..output_offset]);
        if text.len() as u64 > max {
            return Some(Decoded::TooLarge(text.len() as u64));
        }
        match result {
            BrotliResult::NeedsMoreOutput => {}
            BrotliResult::ResultSuccess => {
                return (available_in == 0).then_some(Decoded::Text(text));
            }
            BrotliResult::NeedsMoreInput | BrotliResult::ResultFailure => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn encoded<W: Write>(mut encoder: W, json: &[u8]) -> W {
        encoder.write_all(json).expect("writes to a Vec");
        encoder
    }

    fn text(decoded: Option<Decoded>) -> Option<Vec<u8>> {
        match decoded? {
            Decoded::Text(text) => Some(text),
            Decoded::TooLarge(_) => None,
        }
    }

    #[test]
    fn decodes_only_one_whole_stream_of_one_coding() {
        let json = br#"{"jsonrpc":"2.0","id":1,"result":"0x1"}"#;
        let gzip = encoded(
            flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default()),
            json,
        )
        .finish()
        .expect("writes to a Vec");
        let zlib = encoded(
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default()),
            json,
        )
        .finish()
        .expect("writes to a Vec");
        let raw = encoded(
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default()),
            json,
        )
        .finish()
        .expect("writes to a Vec");
        let trailing = [gzip.as_slice(), b"x"].concat();
        let cut = &gzip[..gzip.len() - 4];
        let cases: Vec<(&str, &[u8])> = vec![
            ("gzip", &gzip),
            ("x-gzip", &gzip),
            ("deflate", &zlib),
            ("deflate", &raw),
            ("GZIP", &gzip),
            ("gzip, gzip", &gzip),
            ("gzip", &trailing),
            ("gzip", cut),
            ("gzip", json),
            ("gzip", b""),
            ("deflate", b""),
            ("zstd", json),
        ];
        let results: Vec<bool> = cases
            .iter()
            .map(|(encoding, bytes)| {
                text(decoded(encoding, bytes, 1000)).as_deref() == Some(json.as_slice())
            })
            .collect();
        assert_eq!(
            results,
            [
                true, true, true, true, false, false, false, false, false, false, false, false
            ]
        );
    }
}
