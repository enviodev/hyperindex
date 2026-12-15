# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 5 samples, each case and implementation in a fresh process; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 11064 | 374 | 29.6x |
| keccak256 32-byte hex to bytes | 9990 | 380 | 26.3x |
| keccak256 Uint8Array | 12793 | 388 | 33.0x |
| sha256 32-byte hex | 2553 | 147 | 17.4x |
| ripemd160 32-byte hex | 2628 | 297 | 8.8x |
| getAddress lowercase | 15863 | 360 | 44.1x |
| getAddress lowercase (hot 1024) | 525 | 349 | 1.5x |
| checksumAddress | 14659 | 364 | 40.3x |
| isAddress checksummed | 19011 | 492 | 38.7x |
| isAddress lowercase | 229 | 85 | 2.7x |
| getContractAddress CREATE | 43441 | 728 | 59.7x |
| getContractAddress CREATE2 | 45829 | 761 | 60.2x |
| labelhash | 10199 | 345 | 29.5x |
| namehash | 62150 | 1318 | 47.1x |
| hashMessage string | 11743 | 375 | 31.3x |
| toEventSelector signature | 15748 | 500 | 31.5x |
| toFunctionSelector signature | 15899 | 673 | 23.6x |
| decodeEventLog Transfer | 22781 | 824 | 27.6x |
| parseEventLogs 100 Transfer logs | 2786030 | 129935 | 21.4x |
| decodeEventLog UniswapV3 Swap | 8890 | 1073 | 8.3x |
| decodeAbiParameters mixed | 10819 | 1519 | 7.1x |
| decodeAbiParameters uint256[32] | 14589 | 2342 | 6.2x |
| encodeAbiParameters mixed | 4164 | 1433 | 2.9x |
| encodeAbiParameters uint256[32] | 3797 | 2828 | 1.3x |
| decodeFunctionData transfer | 18644 | 660 | 28.3x |
| encodeFunctionData transfer | 1380 | 256 | 5.4x |
| decodeFunctionResult balanceOf | 1961 | 206 | 9.5x |
| encodeEventTopics Transfer | 1524 | 202 | 7.6x |
| encodePacked address,uint256 | 544 | 496 | 1.1x |
| hashTypedData Mail | 193313 | 5258 | 36.8x |
| recoverAddress | 1443394 | 33549 | 43.0x |
| recoverMessageAddress | 1277443 | 34023 | 37.5x |
| verifyMessage | 1271103 | 35871 | 35.4x |
| formatUnits 18 | 150 | 148 | 1.0x |
| formatEther | 160 | 152 | 1.1x |
| parseUnits 18 | 221 | 228 | 1.0x |
| hexToBigInt | 113 | 118 | 1.0x |
| hexToNumber | 78 | 75 | 1.0x |
| toHex bigint | 101 | 98 | 1.0x |
| hexToString | 201 | 283 | 0.7x |
| toRlp | 979 | 874 | 1.1x |

Geometric mean: **9.1x** over 41 cases.
