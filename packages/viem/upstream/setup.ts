// viem's own test setup (test/setup.ts in its repository) points errors at a
// fixed version, which its error snapshots print. envio/viem's fallbacks
// throw errors of the npm viem it imports, so that instance gets the same
// settings as the source under test.

import { setErrorConfig } from "envio/viem";

const errorConfig = {
  getDocsUrl: ({ docsBaseUrl, docsPath }: { docsBaseUrl?: string; docsPath?: string }) =>
    docsPath ? `${docsBaseUrl ?? "https://viem.sh"}${docsPath}` : undefined,
  version: "viem@x.y.z",
};

setErrorConfig(errorConfig);
const sourceErrors = await import(`${process.env.ENVIO_VIEM_UPSTREAM_SOURCE}/src/errors/base.ts`);
sourceErrors.setErrorConfig(errorConfig);
