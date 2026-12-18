//! Where each value of a JSON-RPC result sits in its text, so JS builds
//! viem's block, transaction, receipt and log objects from the reply's
//! bytes (`packages/envio/viem/format.js`) instead of `JSON.parse` and
//! viem's formatters: the parse runs here, off the JS thread, and JS copies
//! out only the values.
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
//!   string there. A log's topics then have one entry each: where its
//!   checksummed address (42 characters) is in the text, for a topic past
//!   the first that is `0x`, 24 zeros and 40 hex digits, and -1 for any
//!   other. The addresses are appended to the text, after the JSON, hashed
//!   here, off the JS thread, when the index is made with
//!   `TopicAddresses::Checksummed`; otherwise every entry is -1.
//!
//! A `type` string of at most six letters and digits also carries its
//! value (`type:s0x2`): which fields a transaction has depends on it.
//!
//! Shapes are numbered once per `Shapes`, so each crosses to JS once.
//!
//! In a list of objects, an `s` field whose text equals the same field's
//! in the node before, of the same shape, gets that node's pair, and so
//! does a log topic equal to the same topic of the log before: JS then
//! makes one string for the run of them (a block's logs share its hash,
//! their event's first topic and often a transaction hash).
//!
//! After the `i32`s, padded to an even count `n`, come `n / 2` `f64`s, in
//! the same buffer: for an `s` field whose pair starts at `k`, the value at
//! `k / 2` is the string's number when it is a quantity of at most 13 hex
//! digits (`0x` then `[0-9a-fA-F]`, so every such number is exact), and
//! `NaN` otherwise. JS reads those instead of slicing and parsing the
//! string; `BigInt` and `Number` of the string give the same value.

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

/// Whether an index checksums the address topics of a reply's logs: only
/// an action that decodes events reads them, and hashing them is most of
/// what indexing logs costs.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum TopicAddresses {
    Checksummed,
    Skipped,
}

/// `json`'s index, or `None` where JS should `JSON.parse` it: not ASCII
/// (JS string offsets must be byte offsets), not an object or an array of
/// objects, a key that is not a plain identifier, a repeated key, text that
/// is not JSON, or a new shape past `MAX_SHAPES`.
pub(crate) fn index(
    json: &mut Vec<u8>,
    shapes: &mut Shapes,
    topic_addresses: TopicAddresses,
) -> Option<Vec<i32>> {
    let (mut offsets, addresses) = {
        let mut indexer = Indexer::new(json, shapes)?;
        let start = indexer.skip_whitespace(0);
        let end = indexer.root(start)?;
        if indexer.skip_whitespace(end) != json.len() {
            return None;
        }
        indexer.finish()
    };
    if topic_addresses == TopicAddresses::Checksummed {
        append_addresses(json, &mut offsets, &addresses);
    }
    Some(offsets)
}

/// The index of a whole JSON-RPC reply's `result`, as `index` gives it, or
/// `None` where the reply is to be read as usual: an `error` that is not
/// `null`, no `result`, a result `index` leaves to `JSON.parse`, or text
/// that is not JSON.
pub(crate) fn index_reply(
    json: &mut Vec<u8>,
    shapes: &mut Shapes,
    topic_addresses: TopicAddresses,
) -> Option<Vec<i32>> {
    let (mut offsets, addresses) = index_reply_text(json, shapes)?;
    if topic_addresses == TopicAddresses::Checksummed {
        append_addresses(json, &mut offsets, &addresses);
    }
    Some(offsets)
}

/// The checksummed address of each topic `addresses` names, `(slot, start)`:
/// appended to `json`, its place set at `offsets[slot]`. None past what an
/// `i32` offset reaches.
fn append_addresses(json: &mut Vec<u8>, offsets: &mut [i32], addresses: &[(usize, usize)]) {
    if addresses.is_empty() || json.len() + 42 * addresses.len() > i32::MAX as usize {
        return;
    }
    let lowers: Vec<[u8; 40]> = addresses
        .iter()
        .map(|&(_, start)| {
            let mut lower = [0; 40];
            for (l, d) in lower.iter_mut().zip(&json[start + 26..start + 66]) {
                *l = d.to_ascii_lowercase();
            }
            lower
        })
        .collect();
    let mut checksummed = vec![[0; 42]; lowers.len()];
    crate::hash::checksums(&lowers, &mut checksummed);
    json.reserve(42 * checksummed.len());
    for (&(slot, _), address) in addresses.iter().zip(&checksummed) {
        offsets[slot] = entry(json.len());
        json.extend_from_slice(address);
    }
}

/// `index_reply`'s offsets, and the address topics to append.
fn index_reply_text(json: &[u8], shapes: &mut Shapes) -> Option<(Vec<i32>, AddressTopics)> {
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
    (result && indexer.skip_whitespace(i + 1) == json.len()).then(|| indexer.finish())
}

/// The address topics: the slot of each one's place in the index, and where
/// the topic starts in the text.
type AddressTopics = Vec<(usize, usize)>;

struct Indexer<'a> {
    json: &'a [u8],
    /// Whether `json` has a byte below 0x20: one a string may not hold
    /// unescaped, so strings are checked for them only then.
    control: bool,
    offsets: Vec<i32>,
    shapes: &'a mut Shapes,
    /// Scratch for the shape being built (ASCII).
    shape: Vec<u8>,
    /// Scratch for a node's fields, for the root and for list items.
    fields: [Vec<i32>; 2],
    /// The last shape seen, for the root and for list items, with its id:
    /// a list's items mostly share one.
    last: [(Vec<u8>, i32); 2],
    /// Scratch for a node's quantities: where in `fields`, and the number.
    quantities: [Vec<(usize, f64)>; 2],
    /// The number at half each pair's start in `offsets`: a quantity's,
    /// `NaN` for any other.
    numbers: Vec<f64>,
    addresses: AddressTopics,
    /// Scratch for a list's address topics: which, and where each starts.
    found: Vec<(usize, usize)>,
    /// Scratch for a list item's `s` fields: where each pair is in `fields`.
    string_fields: Vec<usize>,
    /// The list item before, within a list: its shape and its fields.
    previous: (i32, Vec<i32>),
    /// The topics' pairs of the log before, within a list.
    previous_topics: Vec<i32>,
}

impl<'a> Indexer<'a> {
    fn new(json: &'a [u8], shapes: &'a mut Shapes) -> Option<Self> {
        if !json.is_ascii() || i32::try_from(json.len()).is_err() {
            return None;
        }
        // In blocks, with no early exit, for the compiler to vectorize.
        let control = json.chunks(64).any(|block| {
            block
                .iter()
                .fold(false, |found, &byte| found | (byte < 0x20))
        });
        Some(Indexer {
            json,
            control,
            offsets: {
                let mut offsets = Vec::with_capacity(json.len() / 8);
                offsets.resize(5, 0);
                offsets
            },
            shapes,
            shape: Vec::new(),
            fields: [Vec::new(), Vec::new()],
            last: [(Vec::new(), -1), (Vec::new(), -1)],
            quantities: [Vec::new(), Vec::new()],
            numbers: Vec::with_capacity(json.len() / 32),
            addresses: Vec::new(),
            found: Vec::new(),
            string_fields: Vec::new(),
            previous: (-1, Vec::new()),
            previous_topics: Vec::new(),
        })
    }

    /// The offsets, then the quantities' numbers as the module documents;
    /// and the address topics.
    fn finish(mut self) -> (Vec<i32>, AddressTopics) {
        if self.offsets.len() % 2 == 1 {
            self.offsets.push(0);
        }
        self.numbers.resize(self.offsets.len() / 2, f64::NAN);
        // JS reads the numbers through a `Float64Array` on the same buffer:
        // each is two `i32`s holding its bytes in the platform's order.
        self.offsets.reserve(self.offsets.len());
        for number in self.numbers {
            let [a, b, c, d, e, f, g, h] = number.to_ne_bytes();
            self.offsets.extend([
                i32::from_ne_bytes([a, b, c, d]),
                i32::from_ne_bytes([e, f, g, h]),
            ]);
        }
        (self.offsets, self.addresses)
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

/// Whether `text` is one JSON value: what the indexer leaves for `JSON.parse`
/// in JS is checked here, so a reply that is not JSON goes whole to viem.
fn json_text(text: &[u8]) -> bool {
    serde_json::from_slice::<serde::de::IgnoredAny>(text).is_ok()
}

/// `at` as an index entry: `index` checked the text fits.
fn entry(at: usize) -> i32 {
    i32::try_from(at).unwrap_or(i32::MAX)
}

/// Whether `topic` is `0x`, 24 zeros and 40 hex digits: an address.
fn address_topic(topic: &[u8]) -> bool {
    const PREFIX: &[u8; 26] = b"0x000000000000000000000000";
    topic.len() == 66 && topic.starts_with(PREFIX) && topic[26..].iter().all(u8::is_ascii_hexdigit)
}

/// The number of `text`, a string's characters, if it is a quantity of at
/// most 13 hex digits.
fn quantity(text: &[u8]) -> Option<f64> {
    if !(3..=15).contains(&text.len()) {
        return None;
    }
    let mut value = 0u64;
    for &digit in text.strip_prefix(b"0x")? {
        value = value << 4 | u64::from(char::from(digit).to_digit(16)?);
    }
    Some(value as f64)
}

/// The bytes of a key JS can write as an object literal's property name, in
/// the order `JSON.parse` would create it (see `plain_key_end`).
const PLAIN_KEY_BYTE: [bool; 256] = {
    let mut table = [false; 256];
    let mut byte = 0u8;
    loop {
        table[byte as usize] = byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$';
        if byte == u8::MAX {
            break table;
        }
        byte += 1;
    }
};

impl Indexer<'_> {
    /// The text between two offsets of the index.
    fn text(&self, start: i32, end: i32) -> &[u8] {
        let [Ok(start), Ok(end)] = [start, end].map(usize::try_from) else {
            return &[];
        };
        &self.json[start..end]
    }

    fn skip_whitespace(&self, mut at: usize) -> usize {
        while matches!(self.json.get(at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            at += 1;
        }
        at
    }

    /// The end of the string starting at `at` (its opening quote), past its
    /// closing quote, and whether it has escapes. `None` for one that is not
    /// JSON: JS takes a string with no escapes as sliced.
    /// The end of the key starting at `at`, past its closing quote, where JS
    /// can write it as an object literal's property name, in the order
    /// `JSON.parse` would create it: not an integer, and not `__proto__`.
    /// `None` otherwise, an escaped key included.
    fn plain_key_end(&self, at: usize) -> Option<usize> {
        let rest = self.json.get(at + 1..)?;
        let length = rest.iter().position(|&b| !PLAIN_KEY_BYTE[usize::from(b)])?;
        let key = &rest[..length];
        (rest[length] == b'"'
            && key.first().is_some_and(|b| !b.is_ascii_digit())
            && key != b"__proto__")
            .then_some(at + length + 2)
    }

    fn string(&self, at: usize) -> Option<(usize, bool)> {
        let mut escaped = false;
        let mut i = at + 1;
        loop {
            i += memchr::memchr2(b'"', b'\\', self.json.get(i..)?)?;
            if self.json[i] == b'"' {
                let end = i + 1;
                let valid = if escaped {
                    json_text(&self.json[at..end])
                } else {
                    !self.control || self.json[at + 1..i].iter().all(|&byte| byte >= 0x20)
                };
                return valid.then_some((end, escaped));
            }
            escaped = true;
            i += 2;
        }
    }

    /// The end of the array or object starting at `at`, `None` where it is
    /// not JSON: its text is left to `JSON.parse` in JS.
    fn nested(&self, at: usize) -> Option<usize> {
        let end = self.nested_end(at)?;
        json_text(&self.json[at..end]).then_some(end)
    }

    /// The end of the array or object starting at `at`, unchecked inside
    /// but for strings.
    fn nested_end(&self, at: usize) -> Option<usize> {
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
        let text = &self.json[at..at + length];
        (matches!(text, b"null" | b"true" | b"false") || json_text(text)).then_some(at + length)
    }

    /// Indexes the array of objects at `at`: its end, where its nodes'
    /// positions are, and how many.
    fn list(&mut self, at: usize) -> Option<(usize, i32, i32)> {
        let mut nodes = Vec::new();
        self.previous.0 = -1;
        self.previous_topics.clear();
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
    /// escapes: its end, where its pairs are, and how many. `topics`: a
    /// log's, followed by each one's address place.
    fn string_list(&mut self, at: usize, topics: bool) -> Option<(usize, i32, i32)> {
        let positions = self.offsets.len();
        let Some(end) = self.string_pairs(at, topics) else {
            // The list is left to `JSON.parse`: none of its pairs stay.
            self.offsets.truncate(positions);
            return None;
        };
        let count = (self.offsets.len() - positions) / 2;
        if topics {
            self.previous_topics.clear();
            self.previous_topics
                .extend_from_slice(&self.offsets[positions..]);
            let places = self.offsets.len();
            self.offsets.resize(places + count, -1);
            let found = &self.found;
            self.addresses
                .extend(found.iter().map(|&(k, start)| (places + k, start)));
        }
        Some((end, entry(positions), entry(count)))
    }

    /// `string_list`'s pairs, pushed to `offsets`, and its address topics
    /// to `found`: the list's end.
    fn string_pairs(&mut self, at: usize, topics: bool) -> Option<usize> {
        let positions = self.offsets.len();
        self.found.clear();
        let mut i = self.skip_whitespace(at + 1);
        if self.json.get(i) == Some(&b']') {
            return Some(i + 1);
        }
        loop {
            if self.json.get(i) != Some(&b'"') {
                return None;
            }
            let (end, escaped) = self.string(i)?;
            if escaped {
                return None;
            }
            let k = (self.offsets.len() - positions) / 2;
            let text = &self.json[i + 1..end - 1];
            if topics && k > 0 && address_topic(text) {
                self.found.push((k, i + 1));
            }
            let pair = match self.previous_topics.get(2 * k..2 * k + 2) {
                Some(&[start, stop]) if topics && self.text(start, stop) == text => [start, stop],
                _ => [entry(i + 1), entry(end - 1)],
            };
            self.offsets.extend(pair);
            i = self.skip_whitespace(end);
            match self.json.get(i)? {
                b',' => i = self.skip_whitespace(i + 1),
                b']' => return Some(i + 1),
                _ => return None,
            }
        }
    }

    /// Indexes the object at `at` (`root`: whose `transactions` and `logs`
    /// lists are indexed too; otherwise its `topics`): its end and its node's
    /// position.
    fn object(&mut self, at: usize, root: bool) -> Option<(usize, i32)> {
        let depth = usize::from(!root);
        let mut fields = std::mem::take(&mut self.fields[depth]);
        fields.clear();
        let mut quantities = std::mem::take(&mut self.quantities[depth]);
        quantities.clear();
        let mut shape = std::mem::take(&mut self.shape);
        shape.clear();
        let mut string_fields = std::mem::take(&mut self.string_fields);
        string_fields.clear();
        let mut i = self.skip_whitespace(at + 1);
        if self.json.get(i) == Some(&b'}') {
            i += 1;
        } else {
            loop {
                if self.json.get(i) != Some(&b'"') {
                    return None;
                }
                let key_end = self.plain_key_end(i)?;
                let key = &self.json[i + 1..key_end - 1];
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
                            if let Some(number) = quantity(&self.json[i + 1..end - 1]) {
                                quantities.push((fields.len(), number));
                            }
                            string_fields.push(fields.len());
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
                        if let Some((end, positions, count)) = self.string_list(i, !root) {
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
                // Letters and digits only: `,` and `:` would end the field.
                if kind == b's'
                    && key == b"type"
                    && end - i <= 8
                    && self.json[i + 1..end - 1]
                        .iter()
                        .all(u8::is_ascii_alphanumeric)
                {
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
        if !root {
            // The same shape: the same fields, in the same places.
            if self.previous.0 == shape_id {
                for &j in &string_fields {
                    let [start, stop] = [self.previous.1[j], self.previous.1[j + 1]];
                    if self.text(start, stop) == self.text(fields[j], fields[j + 1]) {
                        fields[j] = start;
                        fields[j + 1] = stop;
                    }
                }
            }
            self.previous.0 = shape_id;
            self.previous.1.clone_from(&fields);
        }
        self.string_fields = string_fields;
        let first = self.offsets.len() + 3;
        let node = entry(self.offsets.len());
        self.offsets.extend([shape_id, entry(at), entry(i)]);
        self.offsets.extend_from_slice(&fields);
        if !quantities.is_empty() {
            self.numbers.resize(self.offsets.len() / 2, f64::NAN);
            for &(at, number) in &quantities {
                self.numbers[(first + at) / 2] = number;
            }
        }
        self.fields[depth] = fields;
        self.quantities[depth] = quantities;
        Some((i, node))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An index's offsets, and the numbers after them (`None` for `NaN`).
    fn split(index: Vec<i32>) -> (Vec<i32>, Vec<Option<f64>>) {
        let (offsets, numbers) = index.split_at(index.len() / 2);
        let numbers = numbers
            .chunks(2)
            .map(|pair| {
                let [a, b, c, d] = pair[0].to_ne_bytes();
                let [e, f, g, h] = pair[1].to_ne_bytes();
                Some(f64::from_ne_bytes([a, b, c, d, e, f, g, h])).filter(|number| !number.is_nan())
            })
            .collect();
        (offsets.to_vec(), numbers)
    }

    #[test]
    fn indexes_a_block_with_transactions() {
        let json = br#"{"number":"0x1","nonce":"","to":null,"uncles":[],"transactions":[{"type":"0x2","v":1,"input":"a\"b"}],"x":true}"#;
        let mut shapes = Shapes::default();
        let index =
            index(&mut json.to_vec(), &mut shapes, TopicAddresses::Checksummed).expect("indexed");
        let mut numbers = vec![None; 15];
        numbers[4] = Some(2.0); // the transaction's `type`, at 8
        numbers[9] = Some(1.0); // the block's `number`, at 18
        assert_eq!(
            (split(index), shapes.names),
            (
                (
                    vec![
                        0, 15, 0, 0, 111, // the root: an object, its node at 15, and its text
                        0, 65, 100, 74, 77, 83, 84, 93, 99, // the transaction
                        5,  // positions of `transactions`' nodes
                        1, 0, 111, 11, 14, 25, 25, 32, 36, 46, 48, 1, 14, 106,
                        110, // the block
                    ],
                    numbers
                ),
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
        let first =
            index(&mut json.to_vec(), &mut shapes, TopicAddresses::Checksummed).expect("indexed");
        let second = index(
            &mut br#"{"transactions":["0xc"]}"#.to_vec(),
            &mut shapes,
            TopicAddresses::Checksummed,
        )
        .expect("indexed");
        assert_eq!(
            (split(first), split(second), shapes.names),
            (
                (
                    vec![0, 9, 0, 0, 30, 18, 21, 24, 27, 0, 0, 30, 2, 5],
                    vec![None; 7]
                ),
                (vec![0, 7, 0, 0, 24, 18, 21, 0, 0, 24, 1, 5], vec![None; 6]),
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
        .map(|reply| {
            index_reply(
                &mut reply.to_vec(),
                &mut shapes,
                TopicAddresses::Checksummed,
            )
            .map(split)
        });
        let numbers = vec![None, None, None, None, Some(1.0)];
        assert_eq!(
            indexed,
            [
                Some((vec![0, 5, 0, 33, 44, 0, 33, 44, 39, 42], numbers.clone())),
                Some((vec![0, 5, 0, 46, 57, 0, 46, 57, 52, 55], numbers)),
                None,
                None,
                None
            ]
        );
    }

    #[test]
    fn reads_quantities_of_at_most_13_hex_digits() {
        let json = br#"{"a":"0x0","b":"0x1fffffffffffff","c":"0xfffffffffffff","d":"0x","e":"0xg","f":"0XA","g":"0x00aB","h":"1"}"#;
        let (_, numbers) = split(
            index(
                &mut json.to_vec(),
                &mut Shapes::default(),
                TopicAddresses::Checksummed,
            )
            .expect("indexed"),
        );
        // The node is at 5: its fields' pairs start at 8, 10, ... 22.
        assert_eq!(
            numbers,
            [
                vec![None; 4],
                vec![
                    Some(0.0),
                    None,
                    Some(4503599627370495.0),
                    None,
                    None,
                    None,
                    Some(171.0),
                    None
                ],
            ]
            .concat()
        );
    }

    #[test]
    fn appends_the_checksummed_address_of_each_address_topic() {
        let zeros = "0".repeat(24);
        let address = "f39fd6e51aad88f6f4ce6ab8827279cfffb92266";
        let topic = format!("0x{zeros}{address}");
        let upper = format!("0x{zeros}{}", address.to_uppercase());
        let word = format!("0x1{}{address}", &zeros[1..]);
        let reply = format!(
            r#"[{{"topics":["{topic}","{topic}","{word}","{upper}","0x1"]}},{{"topics":["{topic}"]}}]"#
        );
        let mut json = reply.clone().into_bytes();
        let (offsets, _) = split(
            index(
                &mut json,
                &mut Shapes::default(),
                TopicAddresses::Checksummed,
            )
            .expect("indexed"),
        );
        let at = |i: i32| offsets[usize::try_from(i).expect("an offset")];
        // Each log's topics' places: the node's first field holds the
        // topics' count and where their pairs are, the places after them.
        let places = |log: i32| {
            let node = at(at(1) + log);
            let (count, pairs) = (at(node + 3), at(node + 4));
            (0..count)
                .map(|k| at(pairs + 2 * count + k))
                .collect::<Vec<_>>()
        };
        let address = |place: i32| {
            let start = usize::try_from(place).expect("an address");
            String::from_utf8(json[start..start + 42].to_vec()).expect("ASCII")
        };
        let (first, second) = (places(0), places(1));
        let checksummed = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
        assert_eq!(
            (
                [first[0], first[2], first[4]],
                address(first[1]),
                address(first[3]),
                second,
                json.len() - reply.len(),
            ),
            (
                [-1, -1, -1],
                checksummed.to_string(),
                checksummed.to_string(),
                vec![-1],
                84,
            )
        );
    }

    #[test]
    fn gives_a_value_equal_to_the_node_befores_that_nodes_pair() {
        let json = br#"[{"a":"0x1","b":"0x2","topics":["0x5","0x6"]},{"a":"0x1","b":"0x22","topics":["0x5","0x7"]},{"a":"0x1","c":"0x2"}]"#;
        let (offsets, _) = split(
            index(
                &mut json.to_vec(),
                &mut Shapes::default(),
                TopicAddresses::Skipped,
            )
            .expect("indexed"),
        );
        let at = |i: i32| offsets[usize::try_from(i).expect("an offset")];
        // Each node's string fields' starts, then its topics'.
        let starts = |log: i32| {
            let node = at(at(1) + log);
            let mut starts = vec![at(node + 3), at(node + 5)];
            if log < 2 {
                let (count, pairs) = (at(node + 7), at(node + 8));
                starts.extend((0..count).map(|k| at(pairs + 2 * k)));
            }
            starts
        };
        // Where the `n`th string `value` starts in the text.
        let nth = |value: &str, n: usize| {
            let quoted = format!("\"{value}\"");
            let found = json
                .windows(quoted.len())
                .enumerate()
                .filter(|(_, w)| *w == quoted.as_bytes())
                .nth(n)
                .expect("in the text")
                .0;
            i32::try_from(found + 1).expect("small")
        };
        assert_eq!(
            [starts(0), starts(1), starts(2)],
            [
                vec![nth("0x1", 0), nth("0x2", 0), nth("0x5", 0), nth("0x6", 0)],
                // `a` and the first topic: the first node's.
                vec![nth("0x1", 0), nth("0x22", 0), nth("0x5", 0), nth("0x7", 0)],
                // Another shape: its own text.
                vec![nth("0x1", 2), nth("0x2", 1)],
            ]
        );
    }

    #[test]
    fn checksums_no_address_topic_unless_asked() {
        let topic = format!(
            "0x{}f39fd6e51aad88f6f4ce6ab8827279cfffb92266",
            "0".repeat(24)
        );
        let reply = format!(r#"[{{"topics":["{topic}","{topic}"]}}]"#);
        let mut json = reply.clone().into_bytes();
        let (offsets, _) = split(
            index(&mut json, &mut Shapes::default(), TopicAddresses::Skipped).expect("indexed"),
        );
        let at = |i: i32| offsets[usize::try_from(i).expect("an offset")];
        let node = at(at(1));
        let (count, pairs) = (at(node + 3), at(node + 4));
        let places: Vec<i32> = (0..count).map(|k| at(pairs + 2 * count + k)).collect();
        assert_eq!((places, json), (vec![-1, -1], reply.into_bytes()));
    }

    #[test]
    fn leaves_a_list_of_topics_it_cannot_slice_whole() {
        let mut shapes = Shapes::default();
        let json = br#"[{"topics":["0x1",2],"a":"b"}]"#;
        let (offsets, _) = split(
            index(&mut json.to_vec(), &mut shapes, TopicAddresses::Checksummed).expect("indexed"),
        );
        assert_eq!(
            (offsets, shapes.names),
            (
                vec![1, 12, 1, 0, 30, 0, 1, 29, 11, 20, 26, 27, 5, 0],
                vec![b"topics:j,a:s".to_vec()]
            )
        );
    }

    #[test]
    fn leaves_what_it_cannot_slice_to_json_parse() {
        for json in [
            &br#"{"a":1,"a":2}"#[..],
            br#"{"__proto__":1}"#,
            br#"{"0":1}"#,
            br#"{"1a":1}"#,
            br#"{"":1}"#,
            br#"{"a-b":1}"#,
            br#"{"ab"#,
            br#"{"a\u0041":1}"#,
            "{\"a\":\"\u{e9}\"}".as_bytes(),
            b"[1]",
            b"\"0x1\"",
            br#"{"a":1"#,
        ] {
            assert!(
                index(
                    &mut json.to_vec(),
                    &mut Shapes::default(),
                    TopicAddresses::Checksummed
                )
                .is_none(),
                "{}",
                String::from_utf8_lossy(json)
            );
        }
    }

    /// Replies a server might send, each changed at random many times (a
    /// byte replaced, a run cut, repeated or cut short): the indexer reads
    /// bytes a server chose, so it never panics, and indexes only JSON.
    #[test]
    fn indexes_only_json_and_never_panics_on_changed_replies() {
        let topic = |byte: &str| format!(r#""0x{}""#, byte.repeat(32));
        let address_topic = format!(r#""0x{}{}""#, "00".repeat(12), "ab".repeat(20));
        let log = format!(
            r#"{{"address":"0x{}","topics":[{},{},{}],"data":"0x01","blockNumber":"0x10","logIndex":"0x0","removed":false}}"#,
            "11".repeat(20),
            topic("dd"),
            address_topic,
            address_topic
        );
        let results = [
            format!("[{log},{log}]"),
            r#"{"number":"0x1","hash":"0x22","transactions":[{"type":"0x2","v":1,"input":"a\"b","to":null}],"uncles":[],"x":true,"n":-1.5e3}"#.to_string(),
            r#"{"transactions":["0xa","0xb"],"logsBloom":null}"#.to_string(),
        ];
        let mut state = 0x9e37_79b9_u32;
        let mut random = |n: usize| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as usize % n
        };
        let alphabet = br#"{}[]":,0x\ae1-.n "#;
        let mut indexed = 0;
        for round in 0..30_000 {
            let result = &results[round % results.len()];
            let mut json = if round % 2 == 0 {
                result.as_bytes().to_vec()
            } else {
                format!(r#"{{"jsonrpc":"2.0","id":1,"result":{result}}}"#).into_bytes()
            };
            for _ in 0..1 + random(3) {
                let at = random(json.len() + 1);
                match random(5) {
                    0 if at < json.len() => json[at] = alphabet[random(alphabet.len())],
                    1 => json.insert(at, alphabet[random(alphabet.len())]),
                    2 => json.truncate(at),
                    3 => {
                        let end = (at + random(8)).min(json.len());
                        json.drain(at..end);
                    }
                    _ => {
                        let end = (at + random(16)).min(json.len());
                        let run = json[at..end].to_vec();
                        json.splice(at..at, run);
                    }
                }
            }
            let text = json.clone();
            let mut shapes = Shapes::default();
            let index = if round % 2 == 0 {
                index(&mut json, &mut shapes, TopicAddresses::Checksummed)
            } else {
                index_reply(&mut json, &mut shapes, TopicAddresses::Checksummed)
            };
            if index.is_some() {
                indexed += 1;
                assert!(
                    serde_json::from_slice::<serde_json::Value>(&text).is_ok(),
                    "indexed text that is not JSON: {}",
                    String::from_utf8_lossy(&text)
                );
            }
        }
        // Some changed replies are still JSON, and are indexed.
        assert!(indexed > 1_000, "{indexed} indexed");
    }
}
