// A block as reorg detection compares it: its number and the hash a source
// reported for it. Detection itself runs in the Rust fetch loop.
type blockData = {
  blockHash: string,
  blockNumber: int,
}
