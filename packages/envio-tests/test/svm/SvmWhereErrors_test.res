open Vitest

let configYaml = `
name: svm-where-errors
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
        args:
          - { name: amountIn, type: u64 }
        accounts:
          - source
          - destination
      - name: bare
        discriminator: "0x0a"
      - name: wide
        discriminator: "0x0b"
        args:
          - { name: amountIn, type: u64 }
        accounts:
          - a0
          - a1
          - a2
          - a3
          - a4
          - a5
          - a6
          - a7
          - a8
          - a9
          - a10
`

let typeErrorOf = handlers =>
  try {
    InternalTestIndexer.fromUserApi(~schema=ApiTypesFixtures.schema, ~handlers, ~configYaml)->ignore
    "the type check to fail, but it succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
  }

describe("SVM onInstruction args types", () => {
  // https://github.com/enviodev/hyperindex/issues/1957
  it("reject selecting args only for an instruction with no args layout", t => {
    let errors = typeErrorOf(`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "bare", fields: { instruction: ["args", "accounts"] } },
  async () => {},
);
indexer.onInstruction(
  { program: "Swapper", instruction: "bare", fields: { instruction: ["data", "accounts"] } },
  async () => {},
);
indexer.onInstruction(
  { program: "Swapper", instruction: "swap", fields: { instruction: ["args"] } },
  async () => {},
);
export const onRaw = <I extends "swap" | "bare">(instruction: I) =>
  indexer.onInstruction(
    { program: "Swapper", instruction, fields: { instruction: ["data"] } },
    async () => {},
  );
`)
    t.expect((
      errors->String.split("error TS")->Array.length - 1,
      errors->String.includes("__mock_indexer_handlers.ts(5,"),
      errors->String.includes("Property '__noArgsLayout' is missing"),
    )).toEqual((1, true, true))
  })
})

describe("SVM onInstruction where types", () => {
  it("rejects an account name the instruction doesn't declare", t => {
    let actual = typeErrorOf(`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", where: { accounts: { missing: ["x"] } } },
  async () => {},
);
`)
    t.expect(actual->String.includes("missing")).toBe(true)
  })
})

InternalTestIndexer.fromUserApi(
  ~schema=ApiTypesFixtures.schema,
  ~configYaml,
  ~test=`
import { it, describe } from "vitest";
import { indexer } from "envio";

describe("SVM onInstruction where", () => {
  // An instruction that declares no args has nothing to decode, so selecting
  // \`args\` could only ever hand back an empty object.
  it("rejects selecting args on an instruction that declares none", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        // @ts-expect-error - "bare" has no args layout
        { program: "Swapper", instruction: "bare", fields: { instruction: ["args"] } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid "args" field in the fields.instruction option of the "bare" instruction on program "Swapper". The instruction attaches no args layout in config.yaml, so there is nothing to decode. Remove "args" from the selection, or give the instruction an \\\`args\\\` layout (\\\`args: []\\\` if it takes none).\`,
    );
  });

  it("keeps args selectable on an instruction that declares them", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", fields: { instruction: ["args"] } },
        async () => {},
      ),
    ).not.toThrow();
  });

  it("rejects a non-object where", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: 1 as never },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". Expected an object.\`,
    );
  });

  it("rejects an unknown where field", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { params: {} } as never },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". Unknown field "params". Valid fields: "accounts", "isInner", "block".\`,
    );
  });

  it("rejects a non-boolean isInner", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { isInner: "yes" as never } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". The "isInner" filter must be a boolean.\`,
    );
  });

  it("rejects a filter left undefined or listing nothing", (t) => {
    const errorOf = (where: unknown) => {
      try {
        indexer.onInstruction(
          { program: "Swapper", instruction: "swap", where: where as never },
          async () => {},
        );
        return "no error";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const invalid = 'Invalid where configuration for the "swap" instruction on program "Swapper". ';
    t.expect({
      undefinedAccount: errorOf({ accounts: { a0: undefined } }),
      undefinedIsInner: errorOf({ isInner: undefined }),
      noAlternatives: errorOf({ accounts: [] }),
    }).toEqual({
      undefinedAccount:
        invalid + "\`accounts.a0\` is undefined, which would filter nothing. Give it a value, or leave it out to match any.",
      undefinedIsInner:
        invalid + "\`isInner\` is undefined, which would filter nothing. Give it a value, or leave it out to match any.",
      noAlternatives:
        invalid + 'The "accounts" filter lists nothing, so no instruction could match it. Leave it out to match any.',
    });
  });

  it("rejects a non-object accounts filter", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { accounts: "x" as never } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". Expected "accounts" to be an object or an array of objects.\`,
    );
  });

  it("rejects a non-object entry inside an accounts array", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { accounts: ["x"] as never } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". Each entry in "accounts" must be an object.\`,
    );
  });

  it("rejects an unknown account name", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        {
          program: "Swapper",
          instruction: "swap",
          where: { accounts: { mint: ["So11111111111111111111111111111111111111112"] } as never },
        },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". The instruction has no account named "mint" to filter on. Named accounts: "source", "destination".\`,
    );
  });

  it("rejects filtering an instruction with no named accounts", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        {
          program: "Swapper",
          instruction: "bare",
          where: { accounts: { source: ["So11111111111111111111111111111111111111112"] } as never },
        },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "bare" instruction on program "Swapper". The instruction has no named accounts to filter on. Add \\\`accounts\\\` to it in config.yaml, or attach an IDL.\`,
    );
  });

  it("rejects an account past the tenth position", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        {
          program: "Swapper",
          instruction: "wide",
          where: { accounts: { a10: ["So11111111111111111111111111111111111111112"] } },
        },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "wide" instruction on program "Swapper". Account "a10" is at position 10, and only the first 10 accounts of an instruction can be filtered.\`,
    );
  });

  it("rejects a filter value that is not a base58 pubkey", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { accounts: { source: ["not a pubkey"] } } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". The "source" filter value "not a pubkey" is not a base58 SVM pubkey.\`,
    );
  });

  it("rejects an empty pubkey list", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swap", where: { accounts: { source: [] } } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". The "source" filter must list at least one pubkey.\`,
    );
  });

  it("names the program when it is not configured", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swaper" as never, instruction: "swap", where: {} },
        async () => {},
      ),
    ).toThrowError(
      \`Program "Swaper" is not configured on any chain, so its handler for "swap" would never run. Add it to your config, or remove the registration. Configured programs: "Swapper".\`,
    );
  });

  it("names the instruction when it is not configured on the program", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        { program: "Swapper", instruction: "swep" as never, where: {} },
        async () => {},
      ),
    ).toThrowError(
      \`Instruction "swep" is not configured on program "Swapper", so its handler would never run. Add it to your config, or remove the registration. Configured instructions on "Swapper": "bare", "swap", "wide".\`,
    );
  });

  it("rejects a slot range that only onSlot supports", (t) => {
    t.expect(() =>
      indexer.onInstruction(
        {
          program: "Swapper",
          instruction: "swap",
          where: { block: { slot: { _every: 10 } } as never },
        },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid where configuration for the "swap" instruction on program "Swapper". \\\`block.slot\\\` takes only \\\`_gte\\\`, the block the handler starts at, not "_every". Compare the block in the handler instead, or use \\\`indexer.onSlot\\\`, which takes \\\`_lte\\\` and \\\`_every\\\`.\`,
    );
  });
});
`,
)->ignore
