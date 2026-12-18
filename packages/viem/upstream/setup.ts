// viem's own test setup (test/setup.ts in its repository) points errors at a
// fixed version, which its error snapshots print. envio/viem's fallbacks
// throw errors of the npm viem it imports, so that instance gets the same
// settings as the source under test.

import { beforeEach, expect } from "vitest";
import { setErrorConfig } from "envio/viem";

const errorConfig = {
  getDocsUrl: ({ docsBaseUrl, docsPath }: { docsBaseUrl?: string; docsPath?: string }) =>
    docsPath ? `${docsBaseUrl ?? "https://viem.sh"}${docsPath}` : undefined,
  version: "viem@x.y.z",
};

setErrorConfig(errorConfig);
const sourceErrors = await import(`${process.env.ENVIO_VIEM_UPSTREAM_SOURCE}/src/errors/base.ts`);
sourceErrors.setErrorConfig(errorConfig);

// With anvil, viem's setup also mocks `src/errors/utils.ts`, the helpers its
// errors print a request's URL and a contract's address through. Errors of
// envio/viem's own viem don't reach that mock, so their snapshots go through
// the same mocked helpers here.
const sourceErrorUtils = `${process.env.ENVIO_VIEM_UPSTREAM_SOURCE}/src/errors/utils.ts`;
const printedThroughMock = new WeakSet<object>();
expect.addSnapshotSerializer({
  test: (value) =>
    value instanceof Error &&
    !printedThroughMock.has(value) &&
    process.env.ENVIO_VIEM_ANVIL === "1" &&
    /^(URL: |  address: )/m.test(value.message),
  serialize: (value, config, indentation, depth, refs, printer) => {
    const { getContractAddress, getUrl } = mockedErrorUtils!;
    const message = (value as Error).message
      .replace(/^URL: (.*)$/m, (_, url) => `URL: ${getUrl(url)}`)
      // As viem's ContractFunctionExecutionError: a call with no address,
      // function or args to print has no "Contract Call:" block at all.
      .replace(/^(Contract Call:\n)?  address: +(\S+)\n(  )?/m, (block, heading, address, next) => {
        const printed = getContractAddress(address);
        if (printed) return block.replace(address, printed);
        return heading !== undefined && next === undefined ? "" : (heading ?? "") + (next ?? "");
      });
    const copy = Object.assign(Object.create(Object.getPrototypeOf(value)), value);
    Object.defineProperty(copy, "message", { value: message });
    printedThroughMock.add(copy);
    return printer(copy, config, indentation, depth, refs);
  },
});
let mockedErrorUtils: { getContractAddress: (address: string) => string | undefined; getUrl: (url: string) => string } | undefined;
beforeEach(async () => {
  mockedErrorUtils = await import(sourceErrorUtils);
});
