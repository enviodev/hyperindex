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

To notify another system about indexed data, use an effect with `mode: "durableDeliveryAfterCommit"`. Envio saves each message in the same transaction as the block's data and sends it once that data is committed. A plain `fetch` in a handler would run twice (preload) and could announce a block that a reorg later removes.

What you can rely on:

- **Nothing is lost.** A failed send is retried with backoff, and a restart sends whatever is still pending.
- **Nothing is sent early.** The function runs only after the block's data is committed, never in the preload pass.
- **Reorg-aware.** A message of a block that a reorg removes is not sent if it hasn't gone out yet, and `indexer.onRollback` can tell the receiver about the reorg (see below).
- **Indexing never waits.** Messages go out alongside indexing. At the end block, the indexer exits once everything is sent.
- **One thread.** All chains of the indexer run on one thread, and a handler that throws or runs out of memory stops the whole process, which has to be started again.
- **At least once.** Give each message an id so the receiver can skip a repeat, for example after a restart mid-send.

```ts
import { S, createEffect, indexer } from "envio";

const notifySwap = createEffect(
  {
    name: "notifySwap",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { id: S.string, blockNumber: S.number, pool: S.string, amount: S.bigint },
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 5 } },
      giveUpAfter: "never", // or a duration up to 1 day, e.g. { hours: 1 }
    },
  },
  async ({ input, context }) => {
    const res = await fetch(process.env.ENVIO_WEBHOOK_URL!, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": input.id },
      body: JSON.stringify({ type: "swap", chainId: context.chain.id, ...input, amount: input.amount.toString() }),
    });
    if (!res.ok) throw new Error(`Webhook: HTTP ${res.status}`); // a throw is retried
  }
);

indexer.onEvent({ contract: "Pool", event: "Swap" }, async ({ event, context }) => {
  context.effect(notifySwap, {
    id: `${event.chainId}_${event.block.number}_${event.logIndex}`,
    blockNumber: event.block.number,
    pool: event.srcAddress,
    amount: event.params.amount,
  });
});
```

The call returns right away; don't `await` it. Create the effect at the top level of a handler file. Decide what to send with plain `if`s in the handler, and keep URLs, tokens and topics in the effect's body.

## Ordering and reorgs

Messages are sent in parallel (`ordering: "unordered"`), so a receiver that cares about order sorts by the block number in the message.

A delivery called from `indexer.onRollback` is the exception: on its chain, it goes out after every attempt of the removed blocks has finished, and before any message of the replayed blocks. So the receiver sees the reorg notice exactly between the old and the new version of the chain, and can drop what it got for the removed blocks:

```ts
const notifyReorg = createEffect(
  {
    name: "notifyReorg",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { keptUpToBlock: S.number },
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 5 } }, giveUpAfter: "never" },
  },
  async ({ input, context }) => {
    // The receiver deletes the swaps it stored for this chain above keptUpToBlock.
    const res = await fetch(process.env.ENVIO_WEBHOOK_URL!, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "reorg", chainId: context.chain.id, keptUpToBlock: input.keptUpToBlock }),
    });
    if (!res.ok) throw new Error(`Webhook: HTTP ${res.status}`);
  }
);

indexer.onRollback(async ({ rollback, context }) => {
  context.effect(notifyReorg, { keptUpToBlock: rollback.progressBlockAfter.number });
});
```

Messages of removed blocks that had not gone out yet are never sent, so the receiver only has to undo what it already received.

## Any destination

The function is plain async code, so any npm client works. Create the client once at the top of the module, and make the send throw on failure so it is retried.

| Destination | Package |
|---|---|
| Webhook, any HTTP API | built-in `fetch` (check `res.ok`) |
| Kafka | `kafkajs` |
| RabbitMQ | `amqplib` (confirm channel) |
| Redis Streams, pub/sub | `ioredis` |
| AWS SQS, SNS, EventBridge | `@aws-sdk/client-sqs`, `@aws-sdk/client-sns`, `@aws-sdk/client-eventbridge` |
| Google Pub/Sub | `@google-cloud/pubsub` |
| NATS | `nats` |
| Slack | `@slack/web-api`, or an incoming webhook with `fetch` |
| Discord | a channel webhook with `fetch` |
| Telegram | `grammy`, or the Bot API with `fetch` |
| Email | `resend`, `nodemailer` |
| SMS | `twilio` |
| PagerDuty | `@pagerduty/pdjs`, or Events API v2 with `fetch` |

```ts
// In the effect's function. JSON.stringify can't take a bigint, so convert it first.
const body = JSON.stringify({ ...input, amount: input.amount.toString() });

// Kafka: the id as message key
await producer.send({ topic: "swaps", messages: [{ key: input.id, value: body }] });

// RabbitMQ: a confirm channel, so a lost publish throws
channel.publish("swaps", "", Buffer.from(body), { messageId: input.id, persistent: true });
await channel.waitForConfirms();

// Redis stream
await redis.xadd("swaps", "*", "id", input.id, "body", body);
```

## Good to know

- `input` is all the function gets, apart from `context.log` and `context.chain`. Put everything the message needs into it. Bigints are fine.
- Use `rateLimit: { calls, per }` for a receiver with a quota, like a chat API.
- Pending messages are sent by the effect with the same `name`, read with its `input` schema. Keep both while messages are pending. To change `input`, create a new effect under a new name.
- The `envio_effect_queue` metric shows how many messages of each effect are waiting, and a failing receiver logs a warning at most once a minute.
- In `createTestIndexer`, a delivery shows up in `effectCalls` as `{ input }` and is not sent, so a test can check what would be sent.
- Effect options in general (`timeout`, `retry`, `rateLimit`): see the `indexer-external-reads` skill.
