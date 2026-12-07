// https://github.com/enviodev/hyperindex/issues/1774
// A log timestamp that is no timestamp. Arbitrum's own node sends
// `blockTimestamp: 0x0` on every log, and a node off the spec could send a JSON
// number. Behind a provider that is already trusted, block 250's log sends 0x0
// and block 350's a number, so their headers are read rather than the page
// failing or 0 being stored.
let mock = LogBlockTimestampChain.indexWith(
  ~name="a log timestamp of 0x0 or a number from a trusted provider",
  ~port=18556,
  ~logBlockTimestamp=blockNumber =>
    switch blockNumber {
    | 250 => Some(JSON.String("0x0"))
    | 350 => Some(JSON.Number(350.))
    | _ => LogBlockTimestampChain.correct(blockNumber)
    },
)

Vitest.it("reads the headers of the blocks whose logs sent no timestamp", t => {
  t.expect(mock()->RpcE2eChain.distinctBlocksRead).toEqual(
    [105, 250, 350]->Array.concat(LogBlockTimestampChain.checkedHeadBlocks),
  )
})
