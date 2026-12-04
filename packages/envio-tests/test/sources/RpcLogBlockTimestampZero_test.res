// https://github.com/enviodev/hyperindex/issues/1774
// Arbitrum's own node sends `blockTimestamp: 0x0` on every log, which is no
// timestamp at all. Behind a provider that is already trusted, block 250's
// log comes from such a node, so its header is read rather than its 0 stored.
let mock = LogBlockTimestampChain.indexWith(
  ~name="a log timestamp of 0x0 from a trusted provider",
  ~port=18556,
  ~logBlockTimestamp=blockNumber =>
    blockNumber == 250 ? Some("0x0") : LogBlockTimestampChain.correct(blockNumber),
)

Vitest.it("reads the header of the block whose log sent 0x0", t => {
  t.expect(mock()->RpcE2eChain.distinctBlocksRead).toEqual(
    [105, 250]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks),
  )
})
