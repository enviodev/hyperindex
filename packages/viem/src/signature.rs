//! secp256k1 public key recovery, on libsecp256k1.

use secp256k1::ecdsa::{RecoverableSignature, RecoveryId};
use secp256k1::{Message, Secp256k1, VerifyOnly};
use std::sync::LazyLock;

static SECP: LazyLock<Secp256k1<VerifyOnly>> = LazyLock::new(Secp256k1::verification_only);

/// The uncompressed public key (65 bytes, `0x04` first) that signed `hash`
/// with `r || s` and recovery bit `bit`, or `None` when there is none
/// (r or s zero or not below the curve order, or no point).
pub(crate) fn recover(hash: &[u8; 32], r_s: &[u8; 64], bit: u8) -> Option<[u8; 65]> {
    let id = RecoveryId::try_from(i32::from(bit)).ok()?;
    let signature = RecoverableSignature::from_compact(r_s, id).ok()?;
    let key = SECP
        .recover_ecdsa(Message::from_digest(*hash), &signature)
        .ok()?;
    Some(key.serialize_uncompressed())
}

/// The address of an uncompressed public key: the last 20 bytes of the
/// keccak256 of its coordinates.
pub(crate) fn address_of(public_key: &[u8; 65]) -> [u8; 20] {
    let hash = crate::hash::keccak(&public_key[1..]);
    hash[12..].try_into().expect("20 bytes")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_a_known_signer() {
        // From viem's recoverAddress tests: "hello world" signed by anvil's
        // first account.
        let hash = crate::hash::hash_message(b"hello world");
        let mut r_s = [0u8; 64];
        let sig = "a461f509887bd19e312c0c58467ce8ff8e300d3c1a90b608a760c5b80318eaf15fe57c96f9175d6cd4daad4663763baa7e78836e067d0163e9a2ccf2ff753f5b";
        let mut bytes = Vec::new();
        assert!(crate::hex::decode_digits_into(sig.as_bytes(), &mut bytes));
        r_s.copy_from_slice(&bytes);
        let key = recover(&hash, &r_s, 0).expect("a key");
        assert_eq!(
            String::from_utf8(crate::hash::checksum_bytes(&address_of(&key)).to_vec())
                .expect("ascii"),
            "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
        );
    }
}

#[cfg(test)]
mod timing {
    #[test]
    #[ignore = "timing, run with --release --ignored --nocapture"]
    fn primitives() {
        let hash = crate::hash::hash_message(b"hello world");
        let mut bytes = Vec::new();
        assert!(crate::hex::decode_digits_into(b"a461f509887bd19e312c0c58467ce8ff8e300d3c1a90b608a760c5b80318eaf15fe57c96f9175d6cd4daad4663763baa7e78836e067d0163e9a2ccf2ff753f5b", &mut bytes));
        let mut r_s = [0u8; 64];
        r_s.copy_from_slice(&bytes);
        let n = 20_000u32;
        let start = std::time::Instant::now();
        for _ in 0..n {
            std::hint::black_box(super::recover(std::hint::black_box(&hash), &r_s, 0));
        }
        println!("recover {:?}", start.elapsed() / n);
        let n = 2_000_000u32;
        let mut x = [7u8; 32];
        let start = std::time::Instant::now();
        for _ in 0..n {
            x = crate::hash::keccak(std::hint::black_box(&x));
        }
        println!("keccak32 {:?}", start.elapsed() / n);
        let mut a = [0u8; 20];
        let start = std::time::Instant::now();
        for i in 0..n {
            a[..4].copy_from_slice(&i.to_le_bytes());
            a[19] = a[19].wrapping_add(1);
            std::hint::black_box(crate::hash::checksum_bytes(std::hint::black_box(&a)));
        }
        println!("checksum_bytes varying {:?}", start.elapsed() / n);
        let start = std::time::Instant::now();
        for i in 0..n {
            a[..4].copy_from_slice(&i.to_le_bytes());
            std::hint::black_box(crate::hash::checksum_bytes(std::hint::black_box(&a)));
        }
        println!("checksum_bytes {:?}", start.elapsed() / n);
    }
}
