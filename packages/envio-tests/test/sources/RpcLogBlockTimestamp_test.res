// https://github.com/enviodev/hyperindex/issues/1774
// Most nodes put the block's timestamp on each log they return. Once a header
// read agrees with it, a block whose events need only that is not read again.
let mock = LogBlockTimestampChain.indexWith(
  ~name="log timestamps that agree with the headers",
  ~port=18555,
  ~logBlockTimestamp=LogBlockTimestampChain.correct,
)

// The first page reads block 105's header alone to trust the provider, then
// reads no other header below the checked head blocks, its own block 150's
// included.
Vitest.it("reads below the checked head blocks only the header that earns trust", t => {
  t.expect(mock()->RpcE2eChain.distinctBlocksRead).toEqual(
    [105]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks),
  )
})
