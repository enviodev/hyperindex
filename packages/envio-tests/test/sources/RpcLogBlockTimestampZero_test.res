// https://github.com/enviodev/hyperindex/issues/1774
// Arbitrum's own node sends `blockTimestamp: 0x0` on every log, which is no
// timestamp at all, so every block's header is read as before.
let mock = LogBlockTimestampChain.indexWith(
  ~name="log timestamps of 0x0",
  ~port=18556,
  ~logBlockTimestamp=_ => Some("0x0"),
)

Vitest.it("reads every event's header", t => {
  t.expect(mock()->RpcE2eChain.distinctBlocksRead).toEqual(
    [105, 250, 350]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks),
  )
})
