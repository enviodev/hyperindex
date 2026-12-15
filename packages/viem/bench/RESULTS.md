# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 3 samples; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10398 | 430 | 24.2x |
| keccak256 32-byte hex to bytes | 9913 | 829 | 12.0x |
| keccak256 Uint8Array | 10029 | 376 | 26.7x |
| sha256 32-byte hex | 2325 | 199 | 11.7x |
| ripemd160 32-byte hex | 2593 | 351 | 7.4x |
| getAddress lowercase | 15779 | 610 | 25.9x |
| getAddress lowercase (hot 1024) | 515 | 20 | 25.7x |
| checksumAddress | 14353 | 584 | 24.6x |
| isAddress checksummed | 16777 | 906 | 18.5x |
| isAddress lowercase | 226 | 224 | 1.0x |
| getContractAddress CREATE | 41947 | 39394 | 1.1x |
| getContractAddress CREATE2 | 43582 | 873 | 49.9x |
| labelhash | 10372 | 412 | 25.2x |
| namehash | 61299 | 1711 | 35.8x |
| hashMessage string | 12015 | 429 | 28.0x |
| toEventSelector signature | 14775 | 14215 | 1.0x |
| toFunctionSelector signature | 16193 | 16363 | 1.0x |
| decodeEventLog Transfer | 31339 | 37764 | 0.8x |
| decodeEventLog UniswapV3 Swap | 23887 | 20928 | 1.1x |
| decodeAbiParameters mixed | 7887 | 8022 | 1.0x |
| decodeAbiParameters uint256[32] | 13084 | 13190 | 1.0x |
| encodeAbiParameters mixed | 3168 | 3106 | 1.0x |
| encodeAbiParameters uint256[32] | 3609 | 3477 | 1.0x |
| decodeFunctionData transfer | 30399 | 27992 | 1.1x |
| encodeFunctionData transfer | 1363 | 1379 | 1.0x |
| decodeFunctionResult balanceOf | 1430 | 1516 | 0.9x |
| encodeEventTopics Transfer | 11738 | 12350 | 1.0x |
| encodePacked address,uint256 | 528 | 526 | 1.0x |
| hashTypedData Mail | 201200 | 200924 | 1.0x |
| recoverAddress | 1357446 | 1303533 | 1.0x |
| recoverMessageAddress | 1294839 | 1434882 | 0.9x |
| verifyMessage | 1240492 | 1284714 | 1.0x |
| formatUnits 18 | 150 | 146 | 1.0x |
| formatEther | 151 | 145 | 1.0x |
| parseUnits 18 | 232 | 234 | 1.0x |
| hexToBigInt | 116 | 120 | 1.0x |
| hexToNumber | 77 | 78 | 1.0x |
| toHex bigint | 92 | 92 | 1.0x |
| hexToString | 206 | 216 | 1.0x |
| toRlp | 867 | 850 | 1.0x |

Geometric mean: **2.7x** over 40 cases.
