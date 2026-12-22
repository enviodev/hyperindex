# External Calls

_Please refer to the [documentation website](https://docs.envio.dev) for a thorough guide on all [Envio](https://envio.dev) indexer features_

With HyperIndex, the Effect API allows you to perform external calls from your handlers.
These calls are executed within the handler context and support optional caching and rate limiting.

You can learn more about the Effect API in the [documentation](https://docs.envio.dev/docs/HyperIndex/effect-api).

The following example extends the **factory pattern** example to fetch the **decimal of a token** via an RPC call, indexing Uniswap V3 `PoolCreated` events across Ethereum Mainnet and Arbitrum.

## Create Effect

To create an effect in your handler, use the `createEffect` function from the `envio` package.
This function takes **two arguments**: effect options and a handler function.

Effect options:

- `name`: used for debugging and logging
- `mode`: `"readWithSpeculativeInput"`, an effect that reads data for the handler
- `crossChain`: `false` gives each chain its own cache and makes `context.chain.id` available
- `input`: the input type of the effect
- `output`: the output type of the effect
- `cache`: whether to cache the effect result in the database
- `rateLimit`: limits the execution frequency of this effect, read more in the [documentation](https://docs.envio.dev/docs/HyperIndex/effect-api#options-every-mode-shares)
- `timeout`: limits one attempt of the effect's function
- `retry`: how a throw is retried; indexing waits until the effect returns

## Using Effect

To use the effect, use `context.effect` from your handlers or other effects:

```ts
indexer.onEvent({ contract: "CONTRACT", event: "EVENT" }, async ({ event, context }) => {
  const effectOutput = await context.effect(YOUR_EFFECT, EFFECT_INPUTS);
});
```

## `fetchTokenDetails` Effect

The following effect fetches the **decimal of a token** using an RPC call:

```ts
const fetchTokenDetails = createEffect(
  {
    name: "fetchTokenDetails", // Name used internally for the effect
    mode: "readWithSpeculativeInput", // Returns data to the handler that calls it
    crossChain: false, // Each chain gets its own cache, and context.chain.id picks the RPC client
    input: S.string, // Input: token address
    output: {
      decimal: S.number, // Output: decimal value for the token
    },
    rateLimit: false, // Disable rate limiting for this effect
    timeout: { seconds: 10 }, // Limits one attempt
    // A throw is retried until an attempt returns, and indexing waits for it
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => {
    try {
      const client = CHAIN_CLIENTS[context.chain.id];
      if (!client) {
        context.log.warn(
          `No RPC client configured for chainId ${context.chain.id}`,
        );
        return { decimal: 18 };
      }

      // Call token.decimals() via RPC
      const decimals = await client.readContract({
        address: input as `0x${string}`,
        abi: ERC20_ABI,
        functionName: "decimals",
      });

      return { decimal: Number(decimals) };
    } catch (error) {
      // A revert, or an address with no contract code, won't pass for this
      // token: fall back to 18 decimals, which most tokens use. Anything else
      // (network, rate limit) is thrown, retried, and indexing waits for it.
      const notAToken =
        error instanceof BaseError &&
        error.walk(
          (cause) =>
            cause instanceof ContractFunctionRevertedError ||
            cause instanceof ContractFunctionZeroDataError,
        );
      if (!notAToken) throw error;
      context.log.warn(`Token ${input} has no decimals(): using 18`);
      return { decimal: 18 };
    }
  },
);
```

## Running the Indexer

Add your Envio API key and RPC URLs to the `.env` file, then start the indexer:

```bash
pnpm dev
```

If you make changes to `config.yaml` or `schema.graphql`, regenerate the type files:

```bash
pnpm codegen
```

## GraphQL Playground

While indexer is running, visit the [Envio Console](https://envio.dev/console) to open the GraphQL Playground and query your indexed data.
