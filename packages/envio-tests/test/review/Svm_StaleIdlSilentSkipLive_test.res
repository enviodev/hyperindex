// Live test against solana.hypersync.xyz over four pinned slots. The Jupiter
// IDL that scenarios/svm_flow_xray ships declares 39 `Swap` variants, and the
// program has since grown past 160, so nearly every `route` call on chain
// carries a variant the IDL doesn't know. A call whose data the IDL's layout
// rejects is skipped without a log line or a metric: the `route` handler
// gets none of the 18 calls the program-wide handler sees in the same slots,
// and nothing tells the user the IDL is stale.

@module("node:fs") external readFileSync: (string, string) => string = "readFileSync"

let _apiToken =
  IndexerEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live SVM stale IDL test",
  )

@module("node:url") external fileURLToPath: string => string = "fileURLToPath"
@val external importMetaUrl: string = "import.meta.url"

let jupiterIdl = readFileSync(
  fileURLToPath(importMetaUrl)->String.replaceRegExp(
    /packages[\\/]envio-tests[\\/].*$/,
    "scenarios/svm_flow_xray/idls/jupiter.json",
  ),
  "utf8",
)

let _ = InternalTestIndexer.fromUserApi(
  ~files=dict{"idls/jupiter.json": jupiterIdl},
  ~configYaml=`
name: svm-stale-idl-live
ecosystem: svm
chains:
  - id: solana
    start_slot: 445900010
    end_slot: 445900013
programs:
  - name: Jupiter
    program_id: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4
    idl: idls/jupiter.json
    instructions:
      - name: anyCall
        discriminator: "0x"
`,
  ~schema=`
type Call {
  id: ID!
  handler: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

// sha256("global:route")[..8]
const routeDiscriminator = "e517cb977ae3ad2a";

indexer.onInstruction(
  { program: "Jupiter", instruction: "route", fields: { instruction: ["args", "path"], transaction: ["signature"] } },
  async ({ instruction, context }) => {
    context.Call.set({
      id: \`decoded:\${instruction.transaction.signature}:\${instruction.path.join(".")}\`,
      handler: "route",
    });
  },
);

indexer.onInstruction(
  { program: "Jupiter", instruction: "anyCall", fields: { instruction: ["data", "path"], transaction: ["signature"] } },
  async ({ instruction, context }) => {
    if (Buffer.from(instruction.data).toString("hex").startsWith(routeDiscriminator)) {
      context.Call.set({
        id: \`raw:\${instruction.transaction.signature}:\${instruction.path.join(".")}\`,
        handler: "anyCall",
      });
    }
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM stale IDL (live)", () => {
  it(
    "hands the route handler every route call on chain",
    async (t) => {
      const indexer = createTestIndexer();
      await indexer.process({ chains: { 7565164: { endBlock: 445900013 } } });
      const calls = await indexer.Call.getAll();
      t.expect({
        onChain: calls.filter((call) => call.handler === "anyCall").length,
        decoded: calls.filter((call) => call.handler === "route").length,
      }).toEqual({ onChain: 18, decoded: 18 });
    },
    300_000,
  );
});
`,
)
