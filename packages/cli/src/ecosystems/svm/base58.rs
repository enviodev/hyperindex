//! Base58 text of the 32-byte addresses and hashes and the 64-byte signatures
//! every fetched row is full of. The client crate's own `Display` converts any
//! length through `bs58`, which is several times slower.

pub(crate) const MAX_TEXT_LEN_32: usize = five8::BASE58_ENCODED_32_MAX_LEN;

/// Writes the text of an address or a hash into `buffer` and returns it.
pub(crate) fn write_32<'a>(bytes: &[u8; 32], buffer: &'a mut [u8; MAX_TEXT_LEN_32]) -> &'a str {
    let len = five8::encode_32(bytes, buffer);
    text(&buffer[..usize::from(len)])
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
                assert_eq!(encode_32(&bytes), with_bs58(&bytes));
            }
            for bytes in after_leading_zeros(fill) {
                assert_eq!(encode_64(&bytes), with_bs58(&bytes));
            }
        }
    }

    proptest! {
        #[test]
        fn any_32_bytes_match_bs58(bytes in any::<[u8; 32]>()) {
            prop_assert_eq!(encode_32(&bytes), with_bs58(&bytes));
        }

        #[test]
        fn any_64_bytes_match_bs58(bytes in any::<[u8; 64]>()) {
            prop_assert_eq!(encode_64(&bytes), with_bs58(&bytes));
        }
    }
}
