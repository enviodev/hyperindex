//! keccak256, sha256 and ripemd160, and the hashes viem builds from them:
//! EIP-55 checksums, ENS names, contract addresses and signed messages.

pub(crate) fn keccak(bytes: &[u8]) -> [u8; 32] {
    keccak_asm::Keccak256::digest(bytes).into()
}

pub(crate) fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest as _;
    sha2::Sha256::digest(bytes).into()
}

pub(crate) fn ripemd160(bytes: &[u8]) -> [u8; 20] {
    use ripemd::Digest as _;
    ripemd::Ripemd160::digest(bytes).into()
}

/// The EIP-55 form of 40 hex digits of either case, `0x` included, written
/// into `out`. `None` unless `digits` is exactly 40 hex digits.
pub(crate) fn checksum_into(digits: &[u8], out: &mut [u8; 42]) -> Option<()> {
    if digits.len() != 40 {
        return None;
    }
    let mut lower = [0u8; 40];
    for (l, &d) in lower.iter_mut().zip(digits) {
        if crate::hex::DIGIT[d as usize] == 0xff {
            return None;
        }
        *l = d.to_ascii_lowercase();
    }
    apply_checksum(&lower, out);
    Some(())
}

/// `out` = `0x` and `lower` with each letter uppercased where the matching
/// nibble of keccak256(`lower`) is 8 or more.
fn apply_checksum(lower: &[u8; 40], out: &mut [u8; 42]) {
    apply_checksum_hash(lower, &keccak(lower), out);
}

pub(crate) fn apply_checksum_hash(lower: &[u8; 40], hash: &[u8; 32], out: &mut [u8; 42]) {
    out[0] = b'0';
    out[1] = b'x';
    for (i, pair) in lower.as_chunks::<2>().0.iter().enumerate() {
        // Bit 3 of each nibble, moved to bit 5 (0x20, the ASCII case bit),
        // kept only for letters (bit 6 set): digits have no case.
        let high = (hash[i] >> 2) & 0x20;
        let low = (hash[i] << 2) & 0x20;
        out[2 + 2 * i] = pair[0] ^ (high & (pair[0] >> 1));
        out[3 + 2 * i] = pair[1] ^ (low & (pair[1] >> 1));
    }
}

/// The checksummed address of 20 bytes.
pub(crate) fn checksum_bytes(address: &[u8; 20]) -> [u8; 42] {
    let mut out = [0u8; 42];
    apply_checksum(&lower_hex(address), &mut out);
    out
}

fn lower_hex(address: &[u8; 20]) -> [u8; 40] {
    let mut lower = [0u8; 40];
    for (pair, &b) in lower.as_chunks_mut::<2>().0.iter_mut().zip(address) {
        *pair = [
            crate::hex::DIGITS[usize::from(b >> 4)],
            crate::hex::DIGITS[usize::from(b & 15)],
        ];
    }
    lower
}

/// ENS's encoded label `[<64 hex digits>]`: the labelhash it stands for.
fn encoded_labelhash(label: &[u8]) -> Option<[u8; 32]> {
    if label.len() != 66 || label[0] != b'[' || label[65] != b']' {
        return None;
    }
    // viem's `indexOf(']') !== 65` rejects a label with an earlier `]`, which
    // the digit check below rejects too.
    let mut out = Vec::with_capacity(32);
    if !crate::hex::decode_digits_into(&label[1..65], &mut out) {
        return None;
    }
    out.try_into().ok()
}

pub(crate) fn labelhash(label: &[u8]) -> [u8; 32] {
    if label.is_empty() {
        return [0; 32];
    }
    encoded_labelhash(label).unwrap_or_else(|| keccak(label))
}

pub(crate) fn namehash(name: &[u8]) -> [u8; 32] {
    if name.is_empty() {
        return [0u8; 32];
    }
    node_of(name)
}

/// The node of a name with at least one label (in `x.` the last label is
/// the empty one). Every label is hashed in one batch, as the hashes don't
/// depend on each other; the nodes then fold from the last label, each one
/// keccak of its parent and its label's hash.
fn node_of(name: &[u8]) -> [u8; 32] {
    // Labels hashed per batch: a name of up to eight labels needs no heap.
    const BATCH: usize = 8;
    let mut node = [0u8; 32];
    let mut pair = [0u8; 64];
    let mut rest = name;
    let mut more = true;
    // Batches walk the labels from the last, the order the nodes fold in.
    while more {
        let mut labels: [&[u8]; BATCH] = [&[]; BATCH];
        let mut count = 0;
        while count < BATCH && more {
            match rest.iter().rposition(|&b| b == b'.') {
                Some(dot) => {
                    labels[count] = &rest[dot + 1..];
                    rest = &rest[..dot];
                }
                None => {
                    labels[count] = rest;
                    more = false;
                }
            }
            count += 1;
        }
        let labels = &labels[..count];
        // Encoded labels (`[<hash>]`) carry their hash; the rest are hashed
        // together.
        let mut hashes = [[0u8; 32]; BATCH];
        let mut raw: [&[u8]; BATCH] = [&[]; BATCH];
        let mut raw_at = [0usize; BATCH];
        let mut raw_count = 0;
        for (i, label) in labels.iter().enumerate() {
            match encoded_labelhash(label) {
                Some(hash) => hashes[i] = hash,
                None => {
                    raw[raw_count] = label;
                    raw_at[raw_count] = i;
                    raw_count += 1;
                }
            }
        }
        let mut raw_hashes = [[0u8; 32]; BATCH];
        crate::keccak_x::keccak_many(&raw[..raw_count], &mut raw_hashes[..raw_count]);
        for (&i, hash) in raw_at[..raw_count].iter().zip(&raw_hashes) {
            hashes[i] = *hash;
        }
        for hash in &hashes[..count] {
            pair[..32].copy_from_slice(&node);
            pair[32..].copy_from_slice(hash);
            node = keccak(&pair);
        }
    }
    node
}

/// RLP of a byte string, appended to `out`.
fn rlp_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    if bytes.len() == 1 && bytes[0] < 0x80 {
        out.push(bytes[0]);
    } else {
        rlp_length(out, 0x80, bytes.len());
        out.extend_from_slice(bytes);
    }
}

fn rlp_length(out: &mut Vec<u8>, offset: u8, len: usize) {
    if len <= 55 {
        out.push(offset + u8::try_from(len).expect("at most 55"));
    } else {
        let be = len.to_be_bytes();
        let skip = be.iter().take_while(|&&b| b == 0).count();
        out.push(offset + 55 + u8::try_from(be.len() - skip).expect("at most 8"));
        out.extend_from_slice(&be[skip..]);
    }
}

/// The address a CREATE from `from` with `nonce` (big-endian, no leading
/// zero byte) deploys to.
pub(crate) fn create_address(from: &[u8; 20], nonce: &[u8]) -> [u8; 42] {
    let mut payload = Vec::with_capacity(32);
    rlp_bytes(&mut payload, from);
    rlp_bytes(&mut payload, nonce);
    let mut list = Vec::with_capacity(payload.len() + 2);
    rlp_length(&mut list, 0xc0, payload.len());
    list.extend_from_slice(&payload);
    let hash = keccak(&list);
    checksum_bytes(hash[12..].try_into().expect("20 bytes"))
}

pub(crate) fn create2_address(from: &[u8; 20], salt: &[u8; 32], bytecode_hash: &[u8]) -> [u8; 42] {
    let mut buf = Vec::with_capacity(85);
    buf.push(0xff);
    buf.extend_from_slice(from);
    buf.extend_from_slice(salt);
    buf.extend_from_slice(bytecode_hash);
    let hash = keccak(&buf);
    checksum_bytes(hash[12..].try_into().expect("20 bytes"))
}

/// `"\x19Ethereum Signed Message:\n" + len + message`, hashed.
pub(crate) fn hash_message(message: &[u8]) -> [u8; 32] {
    let mut buf = Vec::with_capacity(message.len() + 32);
    buf.extend_from_slice(b"\x19Ethereum Signed Message:\n");
    buf.extend_from_slice(message.len().to_string().as_bytes());
    buf.extend_from_slice(message);
    keccak(&buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        let mut out = Vec::new();
        crate::hex::encode_into(&mut out, bytes);
        String::from_utf8(out).expect("ascii")
    }

    #[test]
    fn hashes_match_known_vectors() {
        assert_eq!(
            (
                hex(&keccak(b"")),
                hex(&namehash(b"vitalik.eth")),
                String::from_utf8(checksum_bytes(&[0x5a; 20]).to_vec()).expect("ascii"),
            ),
            (
                "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470".to_owned(),
                "0xee6c4522aab0003e8d14cd40a6af439055fd2577951148c14b6cea9a53475835".to_owned(),
                "0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A".to_owned(),
            )
        );
    }
}

/// `checksum_bytes` of each address, hashed eight at a time.
pub(crate) fn checksums(addresses: &[[u8; 20]], out: &mut [[u8; 42]]) {
    for (addresses, out) in addresses.chunks(8).zip(out.chunks_mut(8)) {
        let mut lowers = [[0u8; 40]; 8];
        for (lower, address) in lowers.iter_mut().zip(addresses) {
            *lower = lower_hex(address);
        }
        let lowers = &lowers[..addresses.len()];
        let mut inputs: [&[u8]; 8] = [&[]; 8];
        for (input, lower) in inputs.iter_mut().zip(lowers) {
            *input = lower;
        }
        let mut hashes = [[0u8; 32]; 8];
        crate::keccak_x::keccak_many(&inputs[..addresses.len()], &mut hashes[..addresses.len()]);
        for ((out, lower), hash) in out.iter_mut().zip(lowers).zip(&hashes) {
            apply_checksum_hash(lower, hash, out);
        }
    }
}

/// viem's `normalizeSignature`: `function foo(uint a, (bool x) b)` to
/// `foo(uint256,(bool))`. `None` where viem throws. Bytes stand for UTF-16
/// code units: the parser compares only ASCII, so a multi-byte character is
/// carried through whole either way.
pub(crate) fn normalize_signature(signature: &[u8]) -> Option<Vec<u8>> {
    let mut active = true;
    let mut current: Vec<u8> = Vec::new();
    let mut level: i64 = 0;
    let mut result: Vec<u8> = Vec::with_capacity(signature.len());
    let mut valid = false;
    for &c in signature {
        if c == b'(' || c == b')' || c == b',' {
            active = true;
        }
        if c == b'(' {
            level += 1;
        }
        if c == b')' {
            level -= 1;
        }
        if !active {
            continue;
        }
        if level == 0 {
            if c == b' ' && matches!(result.as_slice(), b"event" | b"function" | b"error" | b"") {
                result.clear();
            } else {
                result.push(c);
                if c == b')' {
                    valid = true;
                    break;
                }
            }
            continue;
        }
        if c == b' ' {
            if !current.ends_with(b",") && !current.ends_with(b"(") {
                current.clear();
                active = false;
            }
            continue;
        }
        result.push(c);
        current.push(c);
    }
    if !valid {
        return None;
    }
    // `([(,])tuple(?=\()` loses `tuple`; `[(,]u?int(?=[),[])` gains `256`.
    let mut out = Vec::with_capacity(result.len() + 16);
    let mut i = 0;
    while i < result.len() {
        let c = result[i];
        out.push(c);
        i += 1;
        if c != b'(' && c != b',' {
            continue;
        }
        let rest = &result[i..];
        if rest.starts_with(b"tuple(") {
            i += 5;
        } else {
            for alias in [&b"uint"[..], b"int"] {
                if rest.starts_with(alias)
                    && matches!(rest.get(alias.len()), Some(b')' | b',' | b'['))
                {
                    out.extend_from_slice(alias);
                    out.extend_from_slice(b"256");
                    i += alias.len();
                    break;
                }
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod signature_tests {
    #[test]
    fn normalizes_like_viem() {
        let cases: Vec<Option<String>> = [
            "function transfer(address to, uint amount) returns (bool)",
            "event Swap(address indexed sender, (uint a, tuple(int b) c)[] d)",
            "foo",
        ]
        .iter()
        .map(|s| {
            super::normalize_signature(s.as_bytes()).map(|v| String::from_utf8(v).expect("utf8"))
        })
        .collect();
        assert_eq!(
            cases,
            vec![
                Some("transfer(address,uint256)".to_owned()),
                Some("Swap(address,(uint256,(int256))[])".to_owned()),
                None
            ]
        );
    }
}

/// See `addressKind` in lib.rs.
pub(crate) fn address_kind(text: &[u8]) -> u8 {
    let Some(digits) = text.strip_prefix(b"0x").filter(|d| d.len() == 40) else {
        return 0;
    };
    let mut upper = false;
    for &b in digits {
        match b {
            b'0'..=b'9' | b'a'..=b'f' => {}
            b'A'..=b'F' => upper = true,
            _ => return 0,
        }
    }
    if !upper {
        return 1;
    }
    let mut address = [0u8; 20];
    for (byte, pair) in address.iter_mut().zip(digits.as_chunks::<2>().0) {
        *byte = (hex_value(pair[0]) << 4) | hex_value(pair[1]);
    }
    if checksum_bytes(&address)[2..] == *digits {
        2
    } else {
        3
    }
}

fn hex_value(digit: u8) -> u8 {
    match digit {
        b'0'..=b'9' => digit - b'0',
        b'a'..=b'f' => digit - b'a' + 10,
        _ => digit - b'A' + 10,
    }
}
