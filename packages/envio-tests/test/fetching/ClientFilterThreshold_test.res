open Vitest

describe("client-side address filtering", () => {
  it("switches a contract over once it holds more than 100k addresses", t => {
    t.expect(Runtime.clientFilterAddressThreshold(TestConfig.default)).toEqual(Some(100_000))
  })
})
