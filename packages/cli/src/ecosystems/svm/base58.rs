//! Base58 text of the 32-byte addresses and hashes and the 64-byte signatures
//! every fetched row is full of. The chain buffer holds them as bytes, and only
//! what a handler reads becomes text. The client crate's own `Display` converts
//! any length through `bs58`, which is several times slower.

/// An account's address, as fetched rows and account filters hold it.
pub(crate) type Pubkey = [u8; 32];

pub(crate) const MAX_TEXT_LEN_32: usize = five8::BASE58_ENCODED_32_MAX_LEN;

/// Writes the text of an address or a hash into `buffer` and returns it.
pub(crate) fn write_32<'a>(bytes: &[u8; 32], buffer: &'a mut [u8; MAX_TEXT_LEN_32]) -> &'a str {
    let len = five8::encode_32(bytes, buffer);
    text(&buffer[..usize::from(len)])
}

/// The address or hash `text` spells, or `None` when it isn't base58 of exactly
/// 32 bytes.
pub(crate) fn decode_32(text: &str) -> Option<[u8; 32]> {
    let mut bytes = [0; 32];
    five8::decode_32(text, &mut bytes).ok()?;
    Some(bytes)
}

/// The text of an address or a hash.
pub(crate) fn encode_32(bytes: &[u8; 32]) -> String {
    write_32(bytes, &mut [0; MAX_TEXT_LEN_32]).to_owned()
}

/// The text of a signature.
pub(crate) fn encode_64(bytes: &[u8; 64]) -> String {
    let mut buffer = [0; five8::BASE58_ENCODED_64_MAX_LEN];
    let len = five8::encode_64(bytes, &mut buffer);
    text(&buffer[..usize::from(len)]).to_owned()
}

/// The text of an address or a hash a table's cell holds.
pub(crate) fn encode_cell_32(cell: &[u8]) -> String {
    encode_32(cell.try_into().expect("the cell holds 32 bytes"))
}

/// The text of a signature a table's cell holds.
pub(crate) fn encode_cell_64(cell: &[u8]) -> String {
    encode_64(cell.try_into().expect("the cell holds 64 bytes"))
}

fn text(digits: &[u8]) -> &str {
    std::str::from_utf8(digits).expect("base58 digits are ASCII")
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use proptest::prelude::*;

    fn with_bs58(bytes: &[u8]) -> String {
        bs58::encode(bytes).into_string()
    }

    /// `N` bytes of `fill` after each possible number of leading zeros, all
    /// zeros included.
    fn after_leading_zeros<const N: usize>(fill: u8) -> impl Iterator<Item = [u8; N]> {
        (0..=N).map(move |zeros| std::array::from_fn(|i| if i < zeros { 0 } else { fill }))
    }

    #[test]
    fn edge_values_match_bs58() {
        for fill in [1, 0xff] {
            for bytes in after_leading_zeros(fill) {
                let text = with_bs58(&bytes);
                assert_eq!((encode_32(&bytes), decode_32(&text)), (text, Some(bytes)));
            }
            for bytes in after_leading_zeros(fill) {
                assert_eq!(encode_64(&bytes), with_bs58(&bytes));
            }
        }
    }

    #[test]
    fn only_base58_of_32_bytes_decodes() {
        let texts = [
            "So11111111111111111111111111111111111111112".to_string(),
            "1".repeat(32),
            String::new(),
            "short".to_string(),
            "not a pubkey".to_string(),
            // '0' is not in the alphabet.
            "0mp02000000000000000000000000000000000000000".to_string(),
            // 31, 33 and 64 bytes.
            "1".repeat(31),
            "1".repeat(33),
            "1".repeat(64),
            // As long as a pubkey's text, but past 32 bytes.
            "z".repeat(44),
        ];
        assert_eq!(
            texts.map(|text| decode_32(&text).is_some()),
            [
                true, true, false, false, false, false, false, false, false, false
            ]
        );
    }

    proptest! {
        #[test]
        fn any_32_bytes_match_bs58(bytes in any::<[u8; 32]>()) {
            let text = with_bs58(&bytes);
            prop_assert_eq!(decode_32(&text), Some(bytes));
            prop_assert_eq!(encode_32(&bytes), text);
        }

        #[test]
        fn any_64_bytes_match_bs58(bytes in any::<[u8; 64]>()) {
            prop_assert_eq!(encode_64(&bytes), with_bs58(&bytes));
        }
    }
}
