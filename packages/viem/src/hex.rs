//! Hex text, as viem writes and reads it: `0x` then lowercase digits out,
//! either case in.

pub(crate) const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// The value of one hex digit, or 0xff.
const fn digit_table() -> [u8; 256] {
    let mut table = [0xffu8; 256];
    let mut i = 0u8;
    while i < 10 {
        table[(b'0' + i) as usize] = i;
        i += 1;
    }
    let mut i = 0u8;
    while i < 6 {
        table[(b'a' + i) as usize] = 10 + i;
        table[(b'A' + i) as usize] = 10 + i;
        i += 1;
    }
    table
}
pub(crate) static DIGIT: [u8; 256] = digit_table();

/// `0x` and the lowercase digits of `bytes`, appended to `out`.
pub(crate) fn encode_into(out: &mut Vec<u8>, bytes: &[u8]) {
    let start = out.len();
    out.reserve(2 + bytes.len() * 2);
    out.extend_from_slice(b"0x");
    if bytes.len() < 16 {
        for &b in bytes {
            out.push(DIGITS[(b >> 4) as usize]);
            out.push(DIGITS[(b & 15) as usize]);
        }
        return;
    }
    out.resize(start + 2 + bytes.len() * 2, 0);
    faster_hex::hex_encode(bytes, &mut out[start + 2..]).expect("sized for the input");
}

/// Decodes the digits after `0x`, appending the bytes to `out`. An odd count
/// reads as if a `0` led, as viem's `hexToBytes` does. `false` on a non-digit.
pub(crate) fn decode_digits_into(digits: &[u8], out: &mut Vec<u8>) -> bool {
    let mut rest = digits;
    out.reserve(digits.len().div_ceil(2));
    if rest.len() % 2 == 1 {
        let d = DIGIT[rest[0] as usize];
        if d == 0xff {
            return false;
        }
        out.push(d);
        rest = &rest[1..];
    }
    if rest.len() < 32 {
        for pair in rest.as_chunks::<2>().0 {
            let hi = DIGIT[pair[0] as usize];
            let lo = DIGIT[pair[1] as usize];
            if (hi | lo) & 0xf0 != 0 {
                return false;
            }
            out.push((hi << 4) | lo);
        }
        return true;
    }
    let start = out.len();
    out.resize(start + rest.len() / 2, 0);
    if faster_hex::hex_decode(rest, &mut out[start..]).is_err() {
        out.truncate(start);
        return false;
    }
    true
}

/// The digits after a `0x` prefix, or `None` without one.
pub(crate) fn digits(text: &[u8]) -> Option<&[u8]> {
    text.strip_prefix(b"0x")
}
