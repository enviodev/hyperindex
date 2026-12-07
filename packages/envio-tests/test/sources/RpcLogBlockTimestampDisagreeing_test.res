// https://github.com/enviodev/hyperindex/issues/1774
// A provider can be load-balanced across nodes that disagree. Block 450's
// header is read as a checked head block after the provider is trusted, and
// its log's timestamp disagrees with it: the page is read again from headers,
// so the wrong timestamp is never stored.
let mock = LogBlockTimestampChain.indexWith(
  ~name="a log timestamp that disagrees once trusted",
  ~port=18557,
  ~logBlockTimestamp=blockNumber =>
    blockNumber == 450
      ? Some(JSON.String((blockNumber + 1000)->RpcE2eChain.hex))
      : LogBlockTimestampChain.correct(blockNumber),
)

// The page holding block 450 covers 400-479 and is asked for twice.
Vitest.it("trusts the provider until the disagreement, then reads the page again", t => {
  t.expect((
    mock()->RpcE2eChain.distinctBlocksRead,
    mock()->RpcE2eChain.logRanges->Array.filter(range => range == "0x190-0x1df")->Array.length,
  )).toEqual(([105]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks), 2))
})
