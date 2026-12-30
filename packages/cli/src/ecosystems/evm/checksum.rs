//! Addresses as handlers get them, in the mixed case that carries a checksum.
//!
//! The case is a hash of the address, which takes longer than decoding the event
//! it is in, and a few addresses are in most events. So each thread keeps the ones
//! it spelled last.

use std::cell::RefCell;

use alloy_primitives::Address;
use arrayvec::ArrayString;

/// `0x` and 40 digits.
pub(crate) type AddressText = ArrayString<42>;

/// A power of two. About a megabyte for each thread that spells addresses.
const KEPT: usize = 1 << 14;

#[derive(Clone, Copy, Default)]
struct Kept {
    address: [u8; 20],
    /// Empty where nothing is kept.
    text: AddressText,
}

thread_local! {
    /// Each address has one place, by its hash, and takes it from the one before.
    static LATEST: RefCell<Box<[Kept]>> = RefCell::new(vec![Kept::default(); KEPT].into());
}

fn place_of(address: &[u8; 20]) -> usize {
    let [head @ .., _, _, _, _, _, _, _, _, _, _, _, _] = *address;
    let [_, _, _, _, _, _, _, _, _, _, _, _, tail @ ..] = *address;
    // Some addresses start or end in many zeros, seldom both.
    let mixed =
        (u64::from_le_bytes(head) ^ u64::from_be_bytes(tail)).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    // Of a product, the high bits depend on every bit of what was multiplied.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "as many bits are left as a place below `KEPT` has"
    )]
    let place = (mixed >> (u64::BITS - KEPT.trailing_zeros())) as usize;
    place
}

pub(crate) fn checksummed(address: &[u8; 20]) -> AddressText {
    LATEST.with_borrow_mut(|latest| {
        let kept = &mut latest[place_of(address)];
        if kept.address != *address || kept.text.is_empty() {
            let mut text = AddressText::new();
            text.push_str(Address::from(*address).to_checksum_buffer(None).as_str());
            *kept = Kept {
                address: *address,
                text,
            };
        }
        kept.text
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    /// Addresses that take each other's place, the first and the last alike.
    #[test]
    fn an_address_is_spelled_as_its_own_whatever_was_kept_in_its_place() {
        let mut in_one_place: Vec<[u8; 20]> = vec![[0; 20]];
        let place = place_of(&[0; 20]);
        for number in 1u64.. {
            let mut address = [0; 20];
            address[..8].copy_from_slice(&number.to_le_bytes());
            if place_of(&address) == place {
                in_one_place.push(address);
            }
            if in_one_place.len() == 4 {
                break;
            }
        }
        let asked: Vec<[u8; 20]> = in_one_place
            .iter()
            .flat_map(|address| [address, address, &in_one_place[0]])
            .copied()
            .collect();
        assert_eq!(
            asked
                .iter()
                .map(|address| checksummed(address).to_string())
                .collect::<Vec<_>>(),
            asked
                .iter()
                .map(|address| Address::from(*address).to_checksum(None))
                .collect::<Vec<_>>()
        );
    }
}
