# envio/viem vs viem

Node v22.23.5, Intel(R) Xeon(R) Processor @ 2.30GHz. Median ns per call over 5 samples, each case and implementation in a fresh process; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with `pnpm --filter envio-viem-tests bench`.

| case | viem (ns) | envio/viem (ns) | speedup |
| --- | ---: | ---: | ---: |
| keccak256 32-byte hex | 10579 | 375 | 28.2x |
| keccak256 32-byte hex to bytes | 10163 | 379 | 26.8x |
| keccak256 Uint8Array | 10242 | 362 | 28.3x |
| sha256 32-byte hex | 3206 | 146 | 22.0x |
| ripemd160 32-byte hex | 3433 | 301 | 11.4x |
| getAddress lowercase | 14874 | 358 | 41.6x |
| getAddress lowercase (hot 1024) | 500 | 354 | 1.4x |
| checksumAddress | 15161 | 367 | 41.3x |
| isAddress checksummed | 19070 | 466 | 41.0x |
| isAddress lowercase | 229 | 84 | 2.7x |
| getContractAddress CREATE | 42541 | 750 | 56.7x |
| getContractAddress CREATE2 | 46976 | 744 | 63.1x |
| labelhash | 10735 | 356 | 30.2x |
| namehash | 60468 | 1226 | 49.3x |
| hashMessage string | 11842 | 379 | 31.3x |
| toEventSelector signature | 15793 | 503 | 31.4x |
| toFunctionSelector signature | 14777 | 524 | 28.2x |
| decodeEventLog Transfer | 18327 | 965 | 19.0x |
| parseEventLogs 100 Transfer logs | 1850979 | 90524 | 20.4x |
| decodeEventLog UniswapV3 Swap | 9145 | 1203 | 7.6x |
| decodeAbiParameters mixed | 7802 | 1534 | 5.1x |
| decodeAbiParameters uint256[32] | 12628 | 2306 | 5.5x |
| encodeAbiParameters mixed | 3863 | 1428 | 2.7x |
| encodeAbiParameters uint256[32] | 3790 | 2707 | 1.4x |
| decodeFunctionData transfer | 18580 | 625 | 29.7x |
| encodeFunctionData transfer | 1618 | 280 | 5.8x |
| decodeFunctionResult balanceOf | 1346 | 194 | 6.9x |
| encodeEventTopics Transfer | 1583 | 173 | 9.1x |
| encodePacked address,uint256 | 492 | 502 | 1.0x |
| hashTypedData Mail | 200043 | 5107 | 39.2x |
| recoverAddress | 1256788 | 33305 | 37.7x |
| recoverMessageAddress | 1297557 | 34492 | 37.6x |
| verifyMessage | 1323198 | 34530 | 38.3x |
| formatUnits 18 | 144 | 148 | 1.0x |
| formatEther | 144 | 149 | 1.0x |
| parseUnits 18 | 231 | 237 | 1.0x |
| hexToBigInt | 117 | 119 | 1.0x |
| hexToNumber | 80 | 77 | 1.0x |
| toHex bigint | 89 | 83 | 1.1x |
| hexToString | 181 | 191 | 0.9x |
| toRlp | 791 | 805 | 1.0x |
| sign | 228154 | 20170 | 11.3x |
| signMessage | 243179 | 21042 | 11.6x |
| signTransaction eip1559 | 250395 | 27953 | 9.0x |
| privateKeyToAccount | 191748 | 15237 | 12.6x |
| privateKeyToAddress | 177567 | 14634 | 12.1x |

Geometric mean: **9.2x** over 46 cases.
