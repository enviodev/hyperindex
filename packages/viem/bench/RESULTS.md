# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 5 samples; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10402 | 368 | 28.2x |
| keccak256 32-byte hex to bytes | 10008 | 891 | 11.2x |
| keccak256 Uint8Array | 10667 | 374 | 28.5x |
| sha256 32-byte hex | 2916 | 141 | 20.6x |
| ripemd160 32-byte hex | 3009 | 300 | 10.0x |
| getAddress lowercase | 15157 | 627 | 24.2x |
| getAddress lowercase (hot 1024) | 512 | 20 | 25.8x |
| checksumAddress | 15077 | 598 | 25.2x |
| isAddress checksummed | 18914 | 923 | 20.5x |
| isAddress lowercase | 231 | 231 | 1.0x |
| getContractAddress CREATE | 42636 | 834 | 51.1x |
| getContractAddress CREATE2 | 44938 | 823 | 54.6x |
| labelhash | 10226 | 351 | 29.1x |
| namehash | 60777 | 1678 | 36.2x |
| hashMessage string | 11929 | 397 | 30.0x |
| toEventSelector signature | 15269 | 728 | 21.0x |
| toFunctionSelector signature | 15558 | 726 | 21.4x |
| decodeEventLog Transfer | 30911 | 2117 | 14.6x |
| decodeEventLog UniswapV3 Swap | 18239 | 1311 | 13.9x |
| decodeAbiParameters mixed | 8005 | 1184 | 6.8x |
| decodeAbiParameters uint256[32] | 14855 | 1833 | 8.1x |
| encodeAbiParameters mixed | 3651 | 1735 | 2.1x |
| encodeAbiParameters uint256[32] | 4044 | 3155 | 1.3x |
| decodeFunctionData transfer | 29134 | 681 | 42.8x |
| encodeFunctionData transfer | 1296 | 449 | 2.9x |
| decodeFunctionResult balanceOf | 1752 | 202 | 8.7x |
| encodeEventTopics Transfer | 13546 | 488 | 27.7x |
| encodePacked address,uint256 | 512 | 504 | 1.0x |
| hashTypedData Mail | 203649 | 4803 | 42.4x |
| recoverAddress | 1231361 | 32878 | 37.5x |
| recoverMessageAddress | 1258668 | 33446 | 37.6x |
| verifyMessage | 1285312 | 33990 | 37.8x |
| formatUnits 18 | 143 | 143 | 1.0x |
| formatEther | 144 | 144 | 1.0x |
| parseUnits 18 | 229 | 232 | 1.0x |
| hexToBigInt | 119 | 115 | 1.0x |
| hexToNumber | 76 | 76 | 1.0x |
| toHex bigint | 86 | 82 | 1.0x |
| hexToString | 198 | 169 | 1.2x |
| toRlp | 819 | 829 | 1.0x |

Geometric mean: **8.8x** over 40 cases.
