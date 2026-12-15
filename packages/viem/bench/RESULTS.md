# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 5 samples, each case and implementation in a fresh process; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10336 | 373 | 27.7x |
| keccak256 32-byte hex to bytes | 10944 | 386 | 28.4x |
| keccak256 Uint8Array | 10304 | 357 | 28.9x |
| sha256 32-byte hex | 3262 | 150 | 21.8x |
| ripemd160 32-byte hex | 3236 | 300 | 10.8x |
| getAddress lowercase | 14794 | 344 | 43.1x |
| getAddress lowercase (hot 1024) | 482 | 352 | 1.4x |
| checksumAddress | 14414 | 356 | 40.5x |
| isAddress checksummed | 19624 | 468 | 41.9x |
| isAddress lowercase | 236 | 84 | 2.8x |
| getContractAddress CREATE | 41958 | 732 | 57.3x |
| getContractAddress CREATE2 | 42652 | 726 | 58.7x |
| labelhash | 10197 | 345 | 29.6x |
| namehash | 60412 | 1195 | 50.5x |
| hashMessage string | 12051 | 377 | 32.0x |
| toEventSelector signature | 15651 | 504 | 31.0x |
| toFunctionSelector signature | 15363 | 481 | 31.9x |
| decodeEventLog Transfer | 18724 | 780 | 24.0x |
| decodeEventLog UniswapV3 Swap | 7659 | 982 | 7.8x |
| decodeAbiParameters mixed | 9292 | 1498 | 6.2x |
| decodeAbiParameters uint256[32] | 12277 | 2195 | 5.6x |
| encodeAbiParameters mixed | 3692 | 1593 | 2.3x |
| encodeAbiParameters uint256[32] | 4541 | 2833 | 1.6x |
| decodeFunctionData transfer | 18794 | 637 | 29.5x |
| encodeFunctionData transfer | 1487 | 264 | 5.6x |
| decodeFunctionResult balanceOf | 1451 | 196 | 7.4x |
| encodeEventTopics Transfer | 1587 | 200 | 7.9x |
| encodePacked address,uint256 | 567 | 546 | 1.0x |
| hashTypedData Mail | 190667 | 5085 | 37.5x |
| recoverAddress | 1205529 | 32659 | 36.9x |
| recoverMessageAddress | 1251583 | 35563 | 35.2x |
| verifyMessage | 1244710 | 33695 | 36.9x |
| formatUnits 18 | 138 | 150 | 0.9x |
| formatEther | 152 | 149 | 1.0x |
| parseUnits 18 | 235 | 238 | 1.0x |
| hexToBigInt | 113 | 112 | 1.0x |
| hexToNumber | 74 | 79 | 0.9x |
| toHex bigint | 83 | 87 | 1.0x |
| hexToString | 166 | 188 | 0.9x |
| toRlp | 816 | 803 | 1.0x |

Geometric mean: **8.8x** over 40 cases.
