// https://github.com/enviodev/hyperindex/issues/1774
// A provider whose log timestamps are wrong from the start is never trusted:
// block 105's header disagrees with its log, and every later header is read.
let mock = LogBlockTimestampChain.indexWith(
  ~name="log timestamps that disagree from the start",
  ~port=18558,
  ~logBlockTimestamp=blockNumber => Some(JSON.String((blockNumber + 1000)->RpcE2eChain.hex)),
)

// Block 105's header, read to judge the provider, is the page's own read of it:
// the block is not asked for again.
Vitest.it("reads every event's header once", t => {
  t.expect(mock()->RpcE2eChain.blocksRead).toEqual(
    [105, 150, 250, 350]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks),
  )
})
