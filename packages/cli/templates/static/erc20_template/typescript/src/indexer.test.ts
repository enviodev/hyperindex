import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";
const { Addresses } = TestHelpers;

describe("Indexer Testing", () => {
  it("Should create accounts from ERC20 Transfer events", async (t) => {
    const indexer = createTestIndexer();

    t.expect(
      await indexer.process({
        chains: {
          1: {
            startBlock: 10_861_674,
            endBlock: 10_861_674,
          },
        },
      }),
      "Should find the first mint at block 10_861_674"
    ).toMatchInlineSnapshot(`
      {
        "changes": [
          {
            "Account": {
              "sets": [
                {
                  "balance": -1000000000000000000000000000n,
                  "id": "0x0000000000000000000000000000000000000000",
                },
                {
                  "balance": 1000000000000000000000000000n,
                  "id": "0x41653c7d61609D856f29355E404F310Ec4142Cfb",
                },
              ],
            },
            "block": 10861674,
            "chainId": 1,
            "eventsProcessed": 1,
          },
        ],
      }
    `);

    t.expect(
      await indexer.process({
        chains: {
          1: {
            startBlock: 10_861_766,
            endBlock: 10_861_766,
          },
        },
      }),
      "Updates existing account balance on transfer"
    ).toMatchInlineSnapshot(`
      {
        "changes": [
          {
            "Account": {
              "sets": [
                {
                  "balance": 2000000000000000000n,
                  "id": "0xe5737257D9406019768167C26f5C6123864ceC1e",
                },
                {
                  "balance": 999999998000000000000000000n,
                  "id": "0x41653c7d61609D856f29355E404F310Ec4142Cfb",
                },
              ],
            },
            "block": 10861766,
            "chainId": 1,
            "eventsProcessed": 1,
          },
        ],
      }
    `);
  });
});

describe("Transfers", () => {
  it("Transfer subtracts the from account balance and adds to the to account balance", async (t) => {
    const indexer = createTestIndexer();

    // Get mock addresses from helpers
    const userAddress1 = Addresses.mockAddresses[0]!;
    const userAddress2 = Addresses.mockAddresses[1]!;

    // Set an initial state for the user. Entities are per-chain (see
    // `disable_default_cross_chain` in config.yaml), so outside a handler,
    // where there is no chain in context, the row says which chain it is on.
    indexer.Account.set({
      id: userAddress1,
      balance: 5n,
      chainId: 1,
    });

    // Create a mock Transfer event from userAddress1 to userAddress2
    // and process it
    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: "ERC20",
              event: "Transfer",
              params: {
                from: userAddress1,
                to: userAddress2,
                value: 3n,
              },
            },
          ],
        },
      },
    });

    const account1 = await indexer.Account.getOrThrow(userAddress1);
    const account2 = await indexer.Account.getOrThrow(userAddress2);

    t.expect(
      { from: account1.balance, to: account2.balance },
      "Transfer of 3 should move balance from userAddress1 (5 → 2) to userAddress2 (0 → 3)"
    ).toEqual({ from: 2n, to: 3n });
  });

  it("A transfer from an account to itself leaves its balance", async (t) => {
    const indexer = createTestIndexer();
    const userAddress = Addresses.mockAddresses[0]!;
    indexer.Account.set({ id: userAddress, balance: 5n, chainId: 1 });

    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: "ERC20",
              event: "Transfer",
              params: { from: userAddress, to: userAddress, value: 3n },
            },
          ],
        },
      },
    });

    const account = await indexer.Account.getOrThrow(userAddress);
    t.expect(account.balance).toBe(5n);
  });
});

describe("Approvals", () => {
  it("An approval creates both accounts, and a later one replaces the amount", async (t) => {
    const indexer = createTestIndexer();
    const owner = Addresses.mockAddresses[0]!;
    const spender = Addresses.mockAddresses[1]!;
    const approve = (value: bigint) =>
      ({ contract: "ERC20", event: "Approval", params: { owner, spender, value } }) as const;

    await indexer.process({ chains: { 1: { simulate: [approve(5n), approve(2n)] } } });

    t.expect({
      accounts: await indexer.Account.getAll(),
      approvals: await indexer.Approval.getAll(),
    }).toEqual({
      accounts: [
        { id: owner, balance: 0n, chainId: 1 },
        { id: spender, balance: 0n, chainId: 1 },
      ],
      approvals: [
        { id: `${owner}-${spender}`, amount: 2n, owner_id: owner, spender_id: spender, chainId: 1 },
      ],
    });
  });
});
