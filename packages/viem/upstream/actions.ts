// viem's tests of the actions envio/viem's client sends from Rust call each
// action as a function of a client: `getBlock(client, args)`. Here such an
// action, given a client on an http transport, is the same method of the
// envio/viem public client over the same URL, with the same client
// settings (chain, account, batch, ...), so viem's own
// expectations check envio/viem's reads. On any other transport it is
// viem's own action.

import * as envio from "envio/viem";

/**
 * The actions envio/viem's createPublicClient replaces, by the file of viem's
 * source that defines each.
 */
export const actions: Record<string, string> = Object.fromEntries(
  [
    "call", "getBalance", "getBlock", "getCode", "getContractEvents", "getFilterChanges", "getFilterLogs", "getLogs", "getStorageAt",
    "getTransaction", "getTransactionCount", "getTransactionReceipt", "multicall", "readContract",
  ].map((name) => [`src/actions/public/${name}.ts`, name]),
);

const clients = new WeakMap<object, any>();

export const throughEnvioClient =
  (name: string, original: (client: any, args?: any) => unknown) =>
  (client: any, args?: any) => {
    if (client?.transport?.type !== "http" || typeof client.transport.url !== "string") return original(client, args);
    let envioClient = clients.get(client);
    if (envioClient === undefined) {
      const { transport } = client;
      envioClient = envio.createPublicClient({
        account: client.account,
        batch: client.batch,
        cacheTime: client.cacheTime,
        ccipRead: client.ccipRead,
        chain: client.chain,
        dataSuffix: client.dataSuffix,
        experimental_blockTag: client.experimental_blockTag,
        key: client.key,
        name: client.name,
        pollingInterval: client.pollingInterval,
        transport: envio.http(transport.url, {
          batch: transport.batch,
          retryCount: transport.retryCount,
          retryDelay: transport.retryDelay,
          timeout: transport.timeout,
        }),
      });
      clients.set(client, envioClient);
    }
    return envioClient[name](args);
  };
