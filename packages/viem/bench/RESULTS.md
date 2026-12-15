# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 7 samples; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10435 | 370 | 28.2x |
| keccak256 32-byte hex to bytes | 9891 | 376 | 26.3x |
| keccak256 Uint8Array | 10013 | 361 | 27.8x |
| sha256 32-byte hex | 2966 | 143 | 20.7x |
| ripemd160 32-byte hex | 2957 | 306 | 9.7x |
| getAddress lowercase | 15097 | 565 | 26.7x |
| getAddress lowercase (hot 1024) | 510 | 20 | 25.8x |
| checksumAddress | 14437 | 614 | 23.5x |
| isAddress checksummed | 18458 | 907 | 20.4x |
| isAddress lowercase | 238 | 231 | 1.0x |
| getContractAddress CREATE | 43301 | 855 | 50.6x |
| getContractAddress CREATE2 | 43496 | 832 | 52.3x |
| labelhash | 10679 | 360 | 29.7x |
| namehash | 60723 | 1705 | 35.6x |
| hashMessage string | 12065 | 398 | 30.3x |
| toEventSelector signature | 16192 | 718 | 22.5x |
| toFunctionSelector signature | 15146 | 720 | 21.0x |
| decodeEventLog Transfer | 29118 | 823 | 35.4x |
| decodeEventLog UniswapV3 Swap | 18349 | 915 | 20.0x |
| decodeAbiParameters mixed | 8826 | 1218 | 7.2x |
| decodeAbiParameters uint256[32] | 13634 | 1723 | 7.9x |
| encodeAbiParameters mixed | 3150 | 1577 | 2.0x |
| encodeAbiParameters uint256[32] | 3879 | 2991 | 1.3x |
| decodeFunctionData transfer | 30589 | 691 | 44.3x |
| encodeFunctionData transfer | 1425 | 469 | 3.0x |
| decodeFunctionResult balanceOf | 1683 | 204 | 8.2x |
| encodeEventTopics Transfer | 13256 | 534 | 24.8x |
| encodePacked address,uint256 | 525 | 540 | 1.0x |
| hashTypedData Mail | 192121 | 4100 | 46.9x |
| recoverAddress | 1274243 | 32821 | 38.8x |
| recoverMessageAddress | 1291621 | 34394 | 37.6x |
| verifyMessage | 1314646 | 36415 | 36.1x |
| formatUnits 18 | 146 | 147 | 1.0x |
| formatEther | 149 | 160 | 0.9x |
| parseUnits 18 | 253 | 237 | 1.1x |
| hexToBigInt | 122 | 120 | 1.0x |
| hexToNumber | 78 | 79 | 1.0x |
| toHex bigint | 95 | 89 | 1.1x |
| hexToString | 211 | 182 | 1.2x |
| toRlp | 844 | 866 | 1.0x |

Geometric mean: **9.3x** over 40 cases.
