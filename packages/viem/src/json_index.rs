//! Where each value of a JSON-RPC result sits in its text, so JS builds
//! viem's block, transaction, receipt and log objects from slices of the
//! reply string (`packages/envio/viem/format.js`) instead of `JSON.parse`
//! and viem's formatters: the parse runs here, off the JS thread, and V8
//! slices share the reply's characters instead of copying them.
//!
//! The index is `i32`s. It starts with the root: `[0, node, 0]` for an
//! object, `[1, positions, count]` for an array of objects, then the
//! result's `[start, end)` in the text (a whole reply, or the result alone).
//! A node is
//! `[shape, start, end]` (the object's text) then a `[start, end)` pair per
//! field, in the reply's order. A field holding a list of objects (a
//! block's `transactions`, a receipt's `logs`) has `[count, positions]`
//! instead; `positions` is where its nodes' positions are. Children come
//! before their parent.
//!
//! A shape names a node's fields and the kind of each value, for JS to
//! build objects of that shape with one generated function:
//! `key:kind` joined by `,`, where kind is
//! - `s`: a string without escapes, sliced without its quotes;
//! - `e`: the empty string;
//! - `x`: a string with escapes, sliced with its quotes for `JSON.parse`;
//! - `n`: `null`;
//! - `t`, `f`: `true`, `false`;
//! - `r`: a number, for `JSON.parse`;
//! - `j`: any other array or object, for `JSON.parse`;
//! - `L`: a list of objects, indexed;
//! - `H`: a list of strings without escapes (a block's transaction
//!   hashes, a log's topics): `[count, positions]`, with `[start, end)` per
//!   string there.
//!
//! A `type` string also carries its value (`type:s0x2`): which fields a
//! transaction has depends on it.
//!
//! Shapes are numbered once per `Shapes`, so each crosses to JS once.

use std::collections::HashMap;

/// The shapes seen, numbered in the order they were first seen.
#[derive(Default)]
pub(crate) struct Shapes {
    ids: HashMap<Vec<u8>, i32>,
    pub(crate) names: Vec<Vec<u8>>,
}

/// Past this many shapes, a reply with a new one is not indexed: an RPC's
/// objects come in a few shapes, and JS compiles a builder for each.
const MAX_SHAPES: usize = 4096;

/// `json`'s index, or `None` where JS should `JSON.parse` it: not ASCII
/// (JS string offsets must be byte offsets), not an object or an array of
/// objects, a key that is not a plain identifier, a repeated key, text that
/// does not parse, or a new shape past `MAX_SHAPES`.
pub(crate) fn index(json: &[u8], shapes: &mut Shapes) -> Option<Vec<i32>> {
    let mut indexer = Indexer::new(json, shapes)?;
    let start = indexer.skip_whitespace(0);
    let end = indexer.root(start)?;
    (indexer.skip_whitespace(end) == json.len()).then_some(indexer.offsets)
}

/// The index of a whole JSON-RPC reply's `result`, as `index` gives it, or
/// `None` where the reply is to be read as usual: an `error` that is not
/// `null`, no `result`, or a result `index` leaves to `JSON.parse`. The
/// reply's other values are not checked.
pub(crate) fn index_reply(json: &[u8], shapes: &mut Shapes) -> Option<Vec<i32>> {
    let mut indexer = Indexer::new(json, shapes)?;
    let mut i = indexer.skip_whitespace(0);
    if json.get(i) != Some(&b'{') {
        return None;
    }
    let mut result = false;
    i = indexer.skip_whitespace(i + 1);
    loop {
        if json.get(i) != Some(&b'"') {
            return None;
        }
        let (key_end, _) = indexer.string(i)?;
        let key = &json[i + 1..key_end - 1];
        i = indexer.skip_whitespace(key_end);
        if json.get(i) != Some(&b':') {
            return None;
        }
        i = indexer.skip_whitespace(i + 1);
        let end = match (key, *json.get(i)?) {
            (b"result", _) if !result => {
                result = true;
                indexer.root(i)?
            }
            (b"result" | b"error", _) if &json[i..indexer.scalar(i).unwrap_or(i)] != b"null" => {
                return None;
            }
            (_, b'"') => indexer.string(i)?.0,
            (_, b'[' | b'{') => indexer.nested(i)?,
            _ => indexer.scalar(i)?,
        };
        i = indexer.skip_whitespace(end);
        match json.get(i)? {
            b',' => i = indexer.skip_whitespace(i + 1),
            b'}' => break,
            _ => return None,
        }
    }
    (result && indexer.skip_whitespace(i + 1) == json.len()).then_some(indexer.offsets)
}

struct Indexer<'a> {
    json: &'a [u8],
    offsets: Vec<i32>,
    shapes: &'a mut Shapes,
    /// Scratch for the shape being built (ASCII).
    shape: Vec<u8>,
    /// Scratch for a node's fields, for the root and for list items.
    fields: [Vec<i32>; 2],
    /// The last shape seen, for the root and for list items, with its id:
    /// a list's items mostly share one.
    last: [(Vec<u8>, i32); 2],
}

impl<'a> Indexer<'a> {
    fn new(json: &'a [u8], shapes: &'a mut Shapes) -> Option<Self> {
        if !json.is_ascii() || i32::try_from(json.len()).is_err() {
            return None;
        }
        Some(Indexer {
            json,
            offsets: vec![0; 5],
            shapes,
            shape: Vec::new(),
            fields: [Vec::new(), Vec::new()],
            last: [(Vec::new(), -1), (Vec::new(), -1)],
        })
    }

    /// Indexes the result at `start` as the root: its end.
    fn root(&mut self, start: usize) -> Option<usize> {
        let (end, root) = match self.json.get(start)? {
            b'{' => {
                let (end, node) = self.object(start, true)?;
                (end, [0, node, 0])
            }
            b'[' => {
                let (end, positions, count) = self.list(start)?;
                (end, [1, positions, count])
            }
            _ => return None,
        };
        self.offsets[..3].copy_from_slice(&root);
        self.offsets[3] = entry(start);
        self.offsets[4] = entry(end);
        Some(end)
    }
}

/// `at` as an index entry: `index` checked the text fits.
fn entry(at: usize) -> i32 {
    i32::try_from(at).unwrap_or(i32::MAX)
}

/// A key JS can write as an object literal's property name, in the order
/// `JSON.parse` would create it: not an integer, and not `__proto__`.
fn plain_key(key: &[u8]) -> bool {
    key.first()
        .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_' || *b == b'$')
        && key
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'$')
        && key != b"__proto__"
}

impl Indexer<'_> {
    fn skip_whitespace(&self, mut at: usize) -> usize {
        while matches!(self.json.get(at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            at += 1;
        }
        at
    }

    /// The end of the string starting at `at` (its opening quote), past its
    /// closing quote, and whether it has escapes.
    fn string(&self, at: usize) -> Option<(usize, bool)> {
        let mut escaped = false;
        let mut i = at + 1;
        loop {
            i += memchr::memchr2(b'"', b'\\', self.json.get(i..)?)?;
            if self.json[i] == b'"' {
                return Some((i + 1, escaped));
            }
            escaped = true;
            i += 2;
        }
    }

    /// The end of the array or object starting at `at`, unchecked inside
    /// but for strings: `JSON.parse` in JS checks it.
    fn nested(&self, at: usize) -> Option<usize> {
        let mut depth = 0usize;
        let mut i = at;
        loop {
            match *self.json.get(i)? {
                b'"' => {
                    i = self.string(i)?.0;
                    continue;
                }
                b'[' | b'{' => depth += 1,
                b']' | b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(i + 1);
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }

    /// The end of the number, `true`, `false` or `null` at `at`.
    fn scalar(&self, at: usize) -> Option<usize> {
        let length = self.json[at..]
            .iter()
            .position(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b'.')))?;
        (length > 0).then_some(at + length)
    }

    /// Indexes the array of objects at `at`: its end, where its nodes'
    /// positions are, and how many.
    fn list(&mut self, at: usize) -> Option<(usize, i32, i32)> {
        let mut nodes = Vec::new();
        let mut i = self.skip_whitespace(at + 1);
        if self.json.get(i) == Some(&b']') {
            i += 1;
        } else {
            loop {
                if self.json.get(i) != Some(&b'{') {
                    return None;
                }
                let (end, node) = self.object(i, false)?;
                nodes.push(node);
                i = self.skip_whitespace(end);
                match self.json.get(i)? {
                    b',' => i = self.skip_whitespace(i + 1),
                    b']' => {
                        i += 1;
                        break;
                    }
                    _ => return None,
                }
            }
        }
        let positions = entry(self.offsets.len());
        let count = entry(nodes.len());
        self.offsets.extend(nodes);
        Some((i, positions, count))
    }

    /// Indexes the list of strings at `at`, if its strings have no
    /// escapes: its end, where its pairs are, and how many.
    fn string_list(&mut self, at: usize) -> Option<(usize, i32, i32)> {
        let mut pairs = Vec::new();
        let mut i = self.skip_whitespace(at + 1);
        if self.json.get(i) == Some(&b']') {
            i += 1;
        } else {
            loop {
                if self.json.get(i) != Some(&b'"') {
                    return None;
                }
                let (end, escaped) = self.string(i)?;
                if escaped {
                    return None;
                }
                pairs.extend([entry(i + 1), entry(end - 1)]);
                i = self.skip_whitespace(end);
                match self.json.get(i)? {
                    b',' => i = self.skip_whitespace(i + 1),
                    b']' => {
                        i += 1;
                        break;
                    }
                    _ => return None,
                }
            }
        }
        let positions = entry(self.offsets.len());
        let count = entry(pairs.len() / 2);
        self.offsets.extend(pairs);
        Some((i, positions, count))
    }

    /// Indexes the object at `at` (`root`: whose `transactions` and `logs`
    /// lists are indexed too; otherwise its `topics`): its end and its node's
    /// position.
    fn object(&mut self, at: usize, root: bool) -> Option<(usize, i32)> {
        let depth = usize::from(!root);
        let mut fields = std::mem::take(&mut self.fields[depth]);
        fields.clear();
        let mut shape = std::mem::take(&mut self.shape);
        shape.clear();
        let mut i = self.skip_whitespace(at + 1);
        if self.json.get(i) == Some(&b'}') {
            i += 1;
        } else {
            loop {
                if self.json.get(i) != Some(&b'"') {
                    return None;
                }
                let (key_end, escaped) = self.string(i)?;
                let key = &self.json[i + 1..key_end - 1];
                if escaped || !plain_key(key) {
                    return None;
                }
                i = self.skip_whitespace(key_end);
                if self.json.get(i) != Some(&b':') {
                    return None;
                }
                i = self.skip_whitespace(i + 1);
                let (end, kind) = match *self.json.get(i)? {
                    b'"' => {
                        let (end, escaped) = self.string(i)?;
                        if escaped {
                            fields.extend([entry(i), entry(end)]);
                            (end, b'x')
                        } else if end == i + 2 {
                            fields.extend([entry(i + 1), entry(i + 1)]);
                            (end, b'e')
                        } else {
                            fields.extend([entry(i + 1), entry(end - 1)]);
                            (end, b's')
                        }
                    }
                    b'[' if root && (key == b"transactions" || key == b"logs") && {
                        let first = self.skip_whitespace(i + 1);
                        self.json.get(first) == Some(&b'{')
                    } =>
                    {
                        // Nested lists write their own shapes: keep this one.
                        self.shape = Vec::new();
                        let (end, positions, count) = self.list(i)?;
                        fields.extend([count, positions]);
                        (end, b'L')
                    }
                    b'[' if (if root {
                        key == b"transactions"
                    } else {
                        key == b"topics"
                    }) && {
                        let first = self.skip_whitespace(i + 1);
                        self.json.get(first) == Some(&b'"')
                    } =>
                    {
                        if let Some((end, positions, count)) = self.string_list(i) {
                            fields.extend([count, positions]);
                            (end, b'H')
                        } else {
                            let end = self.nested(i)?;
                            fields.extend([entry(i), entry(end)]);
                            (end, b'j')
                        }
                    }
                    b'[' | b'{' => {
                        let end = self.nested(i)?;
                        fields.extend([entry(i), entry(end)]);
                        (end, b'j')
                    }
                    _ => {
                        let end = self.scalar(i)?;
                        fields.extend([entry(i), entry(end)]);
                        {
                            let kind = match &self.json[i..end] {
                                b"null" => b'n',
                                b"true" => b't',
                                b"false" => b'f',
                                _ => b'r',
                            };
                            (end, kind)
                        }
                    }
                };
                if !shape.is_empty() {
                    shape.push(b',');
                }
                shape.extend_from_slice(key);
                shape.push(b':');
                shape.push(kind);
                if kind == b's' && key == b"type" && end - i <= 8 {
                    shape.extend_from_slice(&self.json[i + 1..end - 1]);
                }
                i = self.skip_whitespace(end);
                match self.json.get(i)? {
                    b',' => i = self.skip_whitespace(i + 1),
                    b'}' => {
                        i += 1;
                        break;
                    }
                    _ => return None,
                }
            }
        }
        let shape_id = if self.last[depth].0 == shape {
            self.last[depth].1
        } else {
            let id = match self.shapes.ids.get(&shape) {
                Some(&known) => known,
                None => {
                    // Keys repeat in no shape: `JSON.parse` keeps a repeated
                    // key's place and its last value.
                    let mut keys: Vec<&[u8]> = shape
                        .split(|&b| b == b',')
                        .filter_map(|field| field.split(|&b| b == b':').next())
                        .collect();
                    let count = keys.len();
                    keys.sort_unstable();
                    keys.dedup();
                    if keys.len() != count || self.shapes.names.len() >= MAX_SHAPES {
                        return None;
                    }
                    let id = entry(self.shapes.names.len());
                    self.shapes.names.push(shape.clone());
                    self.shapes.ids.insert(shape.clone(), id);
                    id
                }
            };
            self.last[depth].0.clone_from(&shape);
            self.last[depth].1 = id;
            id
        };
        self.shape = shape;
        let node = entry(self.offsets.len());
        self.offsets.extend([shape_id, entry(at), entry(i)]);
        self.offsets.extend_from_slice(&fields);
        self.fields[depth] = fields;
        Some((i, node))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_a_block_with_transactions() {
        let json = br#"{"number":"0x1","nonce":"","to":null,"uncles":[],"transactions":[{"type":"0x2","v":1,"input":"a\"b"}],"x":true}"#;
        let mut shapes = Shapes::default();
        let index = index(json, &mut shapes).expect("indexed");
        assert_eq!(
            (index, shapes.names),
            (
                vec![
                    0, 15, 0, 0, 111, // the root: an object, its node at 15, and its text
                    0, 65, 100, 74, 77, 83, 84, 93, 99, // the transaction
                    5,  // positions of `transactions`' nodes
                    1, 0, 111, 11, 14, 25, 25, 32, 36, 46, 48, 1, 14, 106, 110, // the block
                ],
                vec![
                    b"type:s0x2,v:r,input:x".to_vec(),
                    b"number:s,nonce:e,to:n,uncles:j,transactions:L,x:t".to_vec()
                ]
            )
        );
    }

    #[test]
    fn indexes_transaction_hashes_and_numbers_shapes_once() {
        let mut shapes = Shapes::default();
        let json = br#"{"transactions":["0xa","0xb"]}"#;
        let first = index(json, &mut shapes).expect("indexed");
        let second = index(br#"{"transactions":["0xc"]}"#, &mut shapes).expect("indexed");
        assert_eq!(
            (first, second, shapes.names),
            (
                vec![0, 9, 0, 0, 30, 18, 21, 24, 27, 0, 0, 30, 2, 5],
                vec![0, 7, 0, 0, 24, 18, 21, 0, 0, 24, 1, 5],
                vec![b"transactions:H".to_vec()]
            )
        );
    }

    #[test]
    fn indexes_a_whole_reply_in_place() {
        let mut shapes = Shapes::default();
        let indexed = [
            &br#"{"jsonrpc":"2.0","id":1,"result":{"a":"0x1"}}"#[..],
            br#"{"jsonrpc":"2.0","id":1,"error":null,"result":{"a":"0x1"}}"#,
            br#"{"jsonrpc":"2.0","id":1,"result":{"a":"0x1"},"error":{"code":1}}"#,
            br#"{"jsonrpc":"2.0","id":1,"result":null}"#,
            br#"{"jsonrpc":"2.0","id":1}"#,
        ]
        .map(|reply| index_reply(reply, &mut shapes));
        assert_eq!(
            indexed,
            [
                Some(vec![0, 5, 0, 33, 44, 0, 33, 44, 39, 42]),
                Some(vec![0, 5, 0, 46, 57, 0, 46, 57, 52, 55]),
                None,
                None,
                None
            ]
        );
    }

    #[test]
    fn leaves_what_it_cannot_slice_to_json_parse() {
        for json in [
            &br#"{"a":1,"a":2}"#[..],
            br#"{"__proto__":1}"#,
            br#"{"0":1}"#,
            br#"{"a\u0041":1}"#,
            "{\"a\":\"\u{e9}\"}".as_bytes(),
            b"[1]",
            b"\"0x1\"",
            br#"{"a":1"#,
        ] {
            assert!(
                index(json, &mut Shapes::default()).is_none(),
                "{}",
                String::from_utf8_lossy(json)
            );
        }
    }
}
