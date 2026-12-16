# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 5 samples, each case and implementation in a fresh process; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10501 | 374 | 28.1x |
| keccak256 32-byte hex to bytes | 10159 | 383 | 26.6x |
| keccak256 Uint8Array | 10577 | 347 | 30.5x |
| sha256 32-byte hex | 2972 | 145 | 20.5x |
| ripemd160 32-byte hex | 3037 | 321 | 9.5x |
| getAddress lowercase | 14580 | 353 | 41.3x |
| getAddress lowercase (hot 1024) | 485 | 345 | 1.4x |
| checksumAddress | 14380 | 432 | 33.3x |
| isAddress checksummed | 18609 | 473 | 39.3x |
| isAddress lowercase | 224 | 90 | 2.5x |
| getContractAddress CREATE | 42951 | 756 | 56.8x |
| getContractAddress CREATE2 | 45723 | 758 | 60.4x |
| labelhash | 10924 | 345 | 31.7x |
| namehash | 59285 | 1286 | 46.1x |
| hashMessage string | 12228 | 388 | 31.5x |
| toEventSelector signature | 15750 | 501 | 31.5x |
| toFunctionSelector signature | 15753 | 510 | 30.9x |
| decodeEventLog Transfer | 18603 | 871 | 21.4x |
| parseEventLogs 100 Transfer logs | 1747994 | 90714 | 19.3x |
| decodeEventLog UniswapV3 Swap | 7319 | 1021 | 7.2x |
| decodeAbiParameters mixed | 8734 | 1488 | 5.9x |
| decodeAbiParameters uint256[32] | 14578 | 2046 | 7.1x |
| encodeAbiParameters mixed | 3261 | 1394 | 2.3x |
| encodeAbiParameters uint256[32] | 3910 | 2649 | 1.5x |
| decodeFunctionData transfer | 17981 | 623 | 28.8x |
| encodeFunctionData transfer | 1956 | 285 | 6.9x |
| decodeFunctionResult balanceOf | 2056 | 197 | 10.5x |
| encodeEventTopics Transfer | 1592 | 180 | 8.8x |
| encodePacked address,uint256 | 520 | 515 | 1.0x |
| hashTypedData Mail | 200781 | 4391 | 45.7x |
| recoverAddress | 1234813 | 33737 | 36.6x |
| recoverMessageAddress | 1305127 | 34067 | 38.3x |
| verifyMessage | 1275897 | 34286 | 37.2x |
| formatUnits 18 | 151 | 141 | 1.1x |
| formatEther | 143 | 140 | 1.0x |
| parseUnits 18 | 233 | 226 | 1.0x |
| hexToBigInt | 111 | 117 | 0.9x |
| hexToNumber | 75 | 73 | 1.0x |
| toHex bigint | 87 | 88 | 1.0x |
| hexToString | 170 | 189 | 0.9x |
| toRlp | 819 | 834 | 1.0x |
| sign | 223058 | 20831 | 10.7x |
| signMessage | 265581 | 21003 | 12.6x |
| signTransaction eip1559 | 277002 | 45526 | 6.1x |
| privateKeyToAccount | 251347 | 15468 | 16.2x |
| privateKeyToAddress | 198380 | 14871 | 13.3x |

Geometric mean: **9.3x** over 46 cases.
