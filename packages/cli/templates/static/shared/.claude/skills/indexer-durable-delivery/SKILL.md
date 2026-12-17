---
name: indexer-durable-delivery
description: >-
  Use when an indexer should notify another system about indexed data: send a
  webhook, post to Slack, Discord or Telegram, publish to Kafka, RabbitMQ, SQS
  or a Redis stream, or call any API on each event. Built in: the
  durableDeliveryAfterCommit effect mode saves the message with the block's
  data and sends it after commit, with retries, restarts and reorgs handled.
metadata:
  managed-by: envio
---

# Sending messages from an indexer (durable delivery)

Don't call a webhook or a queue straight from a handler: handlers run twice (preload), a crash loses the message, and a reorg can't take it back. Use an effect with `mode: "durableDeliveryAfterCommit"` instead. Envio saves each call with the block's data and sends it once that data is committed.

What you can rely on:

- **Nothing is lost.** A message is saved in the same transaction as the entities. A failed send is retried, and a restart sends what is still pending.
- **Nothing is sent early.** The function runs only after the block's data is committed. It never runs in the preload pass.
- **Reorgs are handled.** A message of a removed block is not sent if it hasn't gone out yet. To tell the receiver about a reorg, call a delivery from `indexer.onRollback`.
- **Indexing never waits.** Sending happens alongside indexing. At the end block, the indexer exits once everything is sent.
- **At least once.** A message can arrive twice, for example after a crash mid-send. Give it an id and let the receiver ignore duplicates.

```ts
import { S, createEffect, indexer } from "envio";

const notifySwap = createEffect(
  {
    name: "notifySwap",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { id: S.string, pool: S.string, amount: S.bigint },
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 5 } },
      giveUpAfter: "never", // or a duration up to 1 day, e.g. { hours: 1 }
    },
  },
  async ({ input }) => {
    const res = await fetch(process.env.WEBHOOK_URL!, {
      method: "POST",
      headers: { "Idempotency-Key": input.id },
      body: JSON.stringify({ ...input, amount: input.amount.toString() }),
    });
    if (!res.ok) throw new Error(`Webhook: HTTP ${res.status}`); // a throw is retried
  }
);

indexer.onEvent({ contract: "Pool", event: "Swap" }, async ({ event, context }) => {
  context.effect(notifySwap, {
    id: `${event.chainId}_${event.block.number}_${event.logIndex}`,
    pool: event.srcAddress,
    amount: event.params.amount,
  });
});
```

The call returns right away. Create the effect at the top level of a handler file.

## Any destination

The function is plain async code, so any client works. Create the client once, outside the function:

```ts
// Kafka (kafkajs)
await producer.send({ topic: "swaps", messages: [{ key: input.id, value: JSON.stringify(input) }] });

// RabbitMQ (amqplib, a confirm channel so a lost publish throws)
channel.publish("swaps", "", Buffer.from(JSON.stringify(input)), { messageId: input.id, persistent: true });
await channel.waitForConfirms();

// Redis stream (ioredis)
await redis.xadd("swaps", "*", "id", input.id, "pool", input.pool);

// Slack incoming webhook
await fetch(process.env.SLACK_WEBHOOK_URL!, { method: "POST", body: JSON.stringify({ text: `Swap in ${input.pool}` }) });
```

## Good to know

- `input` is all the function gets, apart from `context.log` and `context.chain`. Put everything the message needs into it. Bigints are fine.
- `ordering: "unordered"`: messages are sent in parallel and can arrive in any order.
- Use `rateLimit: { calls, per }` for a receiver with a quota.
- Every message is a row in the `envio_deliveries` table, with `status` `pending`, `succeeded`, `given_up` or `rolled_back`, plus its attempts and last error. The `envio_effect_queue` metric shows how many are waiting.
- Pending messages are sent by the effect with the same `name`, read with its `input` schema. Keep both until nothing is pending, or the indexer stops with an error that says what to do. To change `input`, create a new effect under a new name.
- In `createTestIndexer`, a delivery shows up in `effectCalls` as `{ input }` and is not sent, so a test can check what would be sent.
- Effect options in general (`timeout`, `retry`, `rateLimit`): see the `indexer-external-calls` skill.
