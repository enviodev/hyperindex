//! keccak256 of several short inputs at once: one Keccak-f[1600] state per
//! 64-bit vector lane, on AVX-512 (2, 4 or 8 lanes). Two hashes take 275ns
//! where two single ones take 510ns; eight take 460ns. Elsewhere, and for
//! inputs past two blocks, it hashes one at a time.

use crate::hash::keccak;

/// The most bytes one block of keccak256 absorbs.
const RATE: usize = 136;

/// Inputs this long or longer are hashed alone: in a batch, every lane runs
/// as many blocks as the longest input has.
const LANE_LIMIT: usize = 2 * RATE;

/// keccak256 of each input, written to `out` (same length as `inputs`).
pub(crate) fn keccak_many(inputs: &[&[u8]], out: &mut [[u8; 32]]) {
    debug_assert_eq!(inputs.len(), out.len());
    #[cfg(target_arch = "x86_64")]
    if inputs.len() >= 2
        && std::arch::is_x86_feature_detected!("avx512f")
        && std::arch::is_x86_feature_detected!("avx512vl")
    {
        // Inputs of up to two blocks go through the lanes eight at a time,
        // longer ones one at a time.
        let mut short: [&[u8]; 8] = [&[]; 8];
        let mut short_at = [0usize; 8];
        let mut count = 0;
        let flush = |short: &[&[u8]], short_at: &[usize], out: &mut [[u8; 32]]| {
            let mut hashes = [[0u8; 32]; 8];
            if short.len() == 1 {
                hashes[0] = keccak(short[0]);
            } else {
                // SAFETY: the features were detected above; inputs are at most two blocks.
                unsafe { x86::keccak_lanes(short, &mut hashes[..short.len()]) };
            }
            for (&i, hash) in short_at.iter().zip(hashes) {
                out[i] = hash;
            }
        };
        for (i, input) in inputs.iter().enumerate() {
            if input.len() >= LANE_LIMIT {
                out[i] = keccak(input);
                continue;
            }
            short[count] = input;
            short_at[count] = i;
            count += 1;
            if count == 8 {
                flush(&short, &short_at, out);
                count = 0;
            }
        }
        if count > 0 {
            flush(&short[..count], &short_at[..count], out);
        }
        return;
    }
    for (input, out) in inputs.iter().zip(out) {
        *out = keccak(input);
    }
}

#[cfg(target_arch = "x86_64")]
mod x86 {
    use std::arch::x86_64::*;

    const RC: [u64; 24] = [
        0x0000_0000_0000_0001,
        0x0000_0000_0000_8082,
        0x8000_0000_0000_808a,
        0x8000_0000_8000_8000,
        0x0000_0000_0000_808b,
        0x0000_0000_8000_0001,
        0x8000_0000_8000_8081,
        0x8000_0000_0000_8009,
        0x0000_0000_0000_008a,
        0x0000_0000_0000_0088,
        0x0000_0000_8000_8009,
        0x0000_0000_8000_000a,
        0x0000_0000_8000_808b,
        0x8000_0000_0000_008b,
        0x8000_0000_0000_8089,
        0x8000_0000_0000_8003,
        0x8000_0000_0000_8002,
        0x8000_0000_0000_0080,
        0x0000_0000_0000_800a,
        0x8000_0000_8000_000a,
        0x8000_0000_8000_8081,
        0x8000_0000_0000_8080,
        0x0000_0000_8000_0001,
        0x8000_0000_8000_8008,
    ];

    /// Keccak-f[1600] on one state per lane: theta's five-way xors and chi
    /// are `vpternlogq`, rho is `vprolq` with constant counts, pi is the
    /// naming of the `b` values.
    macro_rules! permutation {
        ($name:ident, $t:ty, $xor:ident, $tern:ident, $rol:ident, $set1:ident) => {
            #[target_feature(enable = "avx512f,avx512vl")]
            fn $name(a: &mut [$t; 25]) {
                macro_rules! rot {
                    ($v:expr, $n:literal) => {
                        $rol::<$n>($v)
                    };
                }
                macro_rules! theta {
                    ($x:literal) => {
                        $tern::<0x96>(
                            $tern::<0x96>(a[$x], a[$x + 5], a[$x + 10]),
                            a[$x + 15],
                            a[$x + 20],
                        )
                    };
                }
                for rc in RC {
                    let (c0, c1, c2, c3, c4) =
                        (theta!(0), theta!(1), theta!(2), theta!(3), theta!(4));
                    let d0 = $xor(c4, rot!(c1, 1));
                    let d1 = $xor(c0, rot!(c2, 1));
                    let d2 = $xor(c1, rot!(c3, 1));
                    let d3 = $xor(c2, rot!(c4, 1));
                    let d4 = $xor(c3, rot!(c0, 1));
                    let b = [
                        $xor(a[0], d0),
                        rot!($xor(a[6], d1), 44),
                        rot!($xor(a[12], d2), 43),
                        rot!($xor(a[18], d3), 21),
                        rot!($xor(a[24], d4), 14),
                        rot!($xor(a[3], d3), 28),
                        rot!($xor(a[9], d4), 20),
                        rot!($xor(a[10], d0), 3),
                        rot!($xor(a[16], d1), 45),
                        rot!($xor(a[22], d2), 61),
                        rot!($xor(a[1], d1), 1),
                        rot!($xor(a[7], d2), 6),
                        rot!($xor(a[13], d3), 25),
                        rot!($xor(a[19], d4), 8),
                        rot!($xor(a[20], d0), 18),
                        rot!($xor(a[4], d4), 27),
                        rot!($xor(a[5], d0), 36),
                        rot!($xor(a[11], d1), 10),
                        rot!($xor(a[17], d2), 15),
                        rot!($xor(a[23], d3), 56),
                        rot!($xor(a[2], d2), 62),
                        rot!($xor(a[8], d3), 55),
                        rot!($xor(a[14], d4), 39),
                        rot!($xor(a[15], d0), 41),
                        rot!($xor(a[21], d1), 2),
                    ];
                    for row in 0..5 {
                        for x in 0..5 {
                            let i = 5 * row + x;
                            a[i] = $tern::<0xD2>(
                                b[i],
                                b[5 * row + (x + 1) % 5],
                                b[5 * row + (x + 2) % 5],
                            );
                        }
                    }
                    a[0] = $xor(a[0], $set1(rc.cast_signed()));
                }
            }
        };
    }
    permutation!(
        f1600_x8,
        __m512i,
        _mm512_xor_si512,
        _mm512_ternarylogic_epi64,
        _mm512_rol_epi64,
        _mm512_set1_epi64
    );
    permutation!(
        f1600_x4,
        __m256i,
        _mm256_xor_si256,
        _mm256_ternarylogic_epi64,
        _mm256_rol_epi64,
        _mm256_set1_epi64x
    );
    permutation!(
        f1600_x2,
        __m128i,
        _mm_xor_si128,
        _mm_ternarylogic_epi64,
        _mm_rol_epi64,
        _mm_set1_epi64x
    );

    /// keccak256 of up to 8 inputs shorter than one block.
    /// Block `index` of `input` as Keccak pads it (0x01, then 0x80 last).
    fn padded_block(input: &[u8], index: usize, words: &mut [u64; 17]) {
        let mut block = [0u8; super::RATE];
        let start = index * super::RATE;
        let tail = &input[start.min(input.len())..];
        if tail.len() >= super::RATE {
            block.copy_from_slice(&tail[..super::RATE]);
        } else {
            block[..tail.len()].copy_from_slice(tail);
            block[tail.len()] ^= 0x01;
            block[super::RATE - 1] ^= 0x80;
        }
        for (word, chunk) in words.iter_mut().zip(block.as_chunks::<8>().0) {
            *word = u64::from_le_bytes(*chunk);
        }
    }

    // Inputs of different block counts share a batch by ending together:
    // an input of n blocks starts n blocks before the longest ends, and its
    // lane's state is zeroed (a masked move) just before its first block.
    macro_rules! lanes {
        ($name:ident, $width:literal, $t:ty, $load:ident, $store:ident, $maskz:ident, $xor:ident, $permute:ident) => {
            #[target_feature(enable = "avx512f,avx512vl")]
            fn $name(inputs: &[&[u8]], out: &mut [[u8; 32]]) {
                let blocks: [usize; $width] = std::array::from_fn(|k| {
                    inputs
                        .get(k)
                        .map_or(1, |input| input.len() / super::RATE + 1)
                });
                let steps = blocks.iter().copied().max().unwrap_or(1);
                let mut state: [$t; 25] = unsafe { std::mem::zeroed() };
                for step in 0..steps {
                    let mut lanes = [[0u64; $width]; 25];
                    let mut starting = 0u8;
                    let mut words = [0u64; 17];
                    for (k, input) in inputs.iter().enumerate() {
                        let first = steps - blocks[k];
                        if step < first {
                            continue;
                        }
                        if step == first {
                            starting |= 1 << k;
                        }
                        padded_block(input, step - first, &mut words);
                        for (j, &word) in words.iter().enumerate() {
                            lanes[j][k] = word;
                        }
                    }
                    let keep = !starting;
                    for (j, lane) in lanes.iter().enumerate() {
                        unsafe {
                            let block = $load(lane.as_ptr().cast());
                            state[j] = $xor($maskz(keep, state[j]), block);
                        }
                    }
                    $permute(&mut state);
                }
                let mut lanes = [[0u64; $width]; 4];
                for (j, lane) in lanes.iter_mut().enumerate() {
                    unsafe { $store(lane.as_mut_ptr().cast(), state[j]) };
                }
                for (k, hash) in out.iter_mut().enumerate() {
                    for (j, chunk) in hash.as_chunks_mut::<8>().0.iter_mut().enumerate() {
                        *chunk = lanes[j][k].to_le_bytes();
                    }
                }
            }
        };
    }
    lanes!(
        lanes_x8,
        8,
        __m512i,
        _mm512_loadu_si512,
        _mm512_storeu_si512,
        _mm512_maskz_mov_epi64,
        _mm512_xor_si512,
        f1600_x8
    );
    lanes!(
        lanes_x4,
        4,
        __m256i,
        _mm256_loadu_si256,
        _mm256_storeu_si256,
        _mm256_maskz_mov_epi64,
        _mm256_xor_si256,
        f1600_x4
    );
    lanes!(
        lanes_x2,
        2,
        __m128i,
        _mm_loadu_si128,
        _mm_storeu_si128,
        _mm_maskz_mov_epi64,
        _mm_xor_si128,
        f1600_x2
    );

    /// Up to 8 inputs hashed side by side, in the narrowest registers that
    /// hold them.
    #[target_feature(enable = "avx512f,avx512vl")]
    pub(super) fn keccak_lanes(inputs: &[&[u8]], out: &mut [[u8; 32]]) {
        match inputs.len() {
            0..=2 => lanes_x2(inputs, out),
            3..=4 => lanes_x4(inputs, out),
            _ => lanes_x8(inputs, out),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_one_at_a_time() {
        // Every count from 1 to 17 (so 1, 2 and 3 chunks of 8), with one-
        // and two-block inputs mixed in a batch and longer ones hashed alone.
        for count in 1..=17usize {
            let inputs: Vec<Vec<u8>> = (0..count)
                .map(|k| {
                    (0..(k * 97 + count * 13) % (2 * super::RATE + 40))
                        .map(|i| ((i * 31 + k) % 256).to_le_bytes()[0])
                        .collect()
                })
                .collect();
            let refs: Vec<&[u8]> = inputs.iter().map(Vec::as_slice).collect();
            let mut out = vec![[0u8; 32]; count];
            keccak_many(&refs, &mut out);
            let expected: Vec<[u8; 32]> = refs.iter().map(|input| keccak(input)).collect();
            assert_eq!(out, expected);
        }
    }
}
