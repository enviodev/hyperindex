import { indexer } from "envio";

indexer.onEvent(
  { contract: "ERC20", event: "Approval" },
  async ({ event, context }) => {
    const { owner, spender, value } = event.params;

    // Either account can be in an approval before it ever holds the token.
    await Promise.all([
      context.Account.getOrCreate({ id: owner, balance: 0n }),
      context.Account.getOrCreate({ id: spender, balance: 0n }),
    ]);

    // A new approval replaces the amount of the previous one.
    context.Approval.set({
      id: `${owner}-${spender}`,
      amount: value,
      owner_id: owner,
      spender_id: spender,
    });
  },
);

indexer.onEvent(
  { contract: "ERC20", event: "Transfer" },
  async ({ event, context }) => {
    const { from, to, value } = event.params;

    // A transfer to oneself moves nothing. Below, the two writes would be to
    // one account, and the second would undo the first.
    if (from === to) return;

    const [sender, receiver] = await Promise.all([
      context.Account.getOrCreate({ id: from, balance: 0n }),
      context.Account.getOrCreate({ id: to, balance: 0n }),
    ]);

    // Mints come from the zero address, so its balance goes below zero.
    context.Account.set({ ...sender, balance: sender.balance - value });
    context.Account.set({ ...receiver, balance: receiver.balance + value });
  },
);
