//! secp256k1 signing and public key recovery, on libsecp256k1.

use secp256k1::ecdsa::{RecoverableSignature, RecoveryId};
use secp256k1::{Message, PublicKey, Secp256k1, SecretKey, SignOnly, VerifyOnly};
use std::sync::LazyLock;

static SECP: LazyLock<Secp256k1<VerifyOnly>> = LazyLock::new(Secp256k1::verification_only);
static SIGNER: LazyLock<Secp256k1<SignOnly>> = LazyLock::new(Secp256k1::signing_only);

/// `hash` signed with `private_key`: `r || s`, `s` in the lower half of the
/// curve order, and the recovery bit. The nonce is RFC 6979's, as noble's
/// without extra entropy, so the signature is the one viem's `sign` makes.
/// `None` for a key that is zero or not below the curve order.
pub(crate) fn sign(hash: &[u8; 32], private_key: &[u8; 32]) -> Option<([u8; 64], u8)> {
    let key = SecretKey::from_byte_array(*private_key).ok()?;
    let (id, r_s) = SIGNER
        .sign_ecdsa_recoverable(Message::from_digest(*hash), &key)
        .serialize_compact();
    Some((r_s, u8::from(i32::from(id) == 1)))
}

/// The uncompressed public key (65 bytes, `0x04` first) of `private_key`, or
/// `None` for a key that is zero or not below the curve order.
pub(crate) fn public_key(private_key: &[u8; 32]) -> Option<[u8; 65]> {
    let key = SecretKey::from_byte_array(*private_key).ok()?;
    Some(PublicKey::from_secret_key(&SIGNER, &key).serialize_uncompressed())
}

/// Why no public key signed a hash with a signature.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RecoverFailure {
    /// `r` or `s` is zero or not below the curve order, or the bit isn't 0 or 1.
    Invalid,
    /// `r` is no point's x-coordinate: noble's "Point is not on curve".
    NotOnCurve,
    /// The recovered point is the point at infinity.
    Infinity,
}

/// The uncompressed public key (65 bytes, `0x04` first) that signed `hash`
/// with `r || s` and recovery bit `bit`.
pub(crate) fn recover(
    hash: &[u8; 32],
    r_s: &[u8; 64],
    bit: u8,
) -> Result<[u8; 65], RecoverFailure> {
    let id = RecoveryId::try_from(i32::from(bit)).map_err(|_| RecoverFailure::Invalid)?;
    let signature =
        RecoverableSignature::from_compact(r_s, id).map_err(|_| RecoverFailure::Invalid)?;
    match SECP.recover_ecdsa(Message::from_digest(*hash), &signature) {
        Ok(key) => Ok(key.serialize_uncompressed()),
        Err(_) => {
            // libsecp256k1 fails both ways alike: R is the point whose x is r.
            let mut compressed = [0u8; 33];
            compressed[0] = 0x02 | bit;
            compressed[1..].copy_from_slice(&r_s[..32]);
            Err(if PublicKey::from_slice(&compressed).is_ok() {
                RecoverFailure::Infinity
            } else {
                RecoverFailure::NotOnCurve
            })
        }
    }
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
mod signing {
    use super::*;

    #[test]
    fn signs_as_viem() {
        // From viem's sign tests: "hello world" signed by anvil's first account.
        let hash = crate::hash::hash_message(b"hello world");
        let mut bytes = Vec::new();
        assert!(crate::hex::decode_digits_into(
            b"ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
            &mut bytes
        ));
        let key: [u8; 32] = bytes.as_slice().try_into().expect("32 bytes");
        let (r_s, bit) = sign(&hash, &key).expect("a signature");
        let mut signature = Vec::new();
        crate::hex::encode_into(&mut signature, &r_s);
        let public_key = public_key(&key).expect("a key");
        assert_eq!(
            (
                String::from_utf8(signature).expect("ascii"),
                bit,
                String::from_utf8(crate::hash::checksum_bytes(&address_of(&public_key)).to_vec())
                    .expect("ascii"),
                sign(&hash, &[0; 32]),
                sign(&hash, &[0xff; 32]),
            ),
            (
                "0xa461f509887bd19e312c0c58467ce8ff8e300d3c1a90b608a760c5b80318eaf15fe57c96f9175d6cd4daad4663763baa7e78836e067d0163e9a2ccf2ff753f5b".to_owned(),
                0,
                "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266".to_owned(),
                None,
                None,
            )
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
            let _ = std::hint::black_box(super::recover(std::hint::black_box(&hash), &r_s, 0));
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
