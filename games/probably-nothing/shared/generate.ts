// Writes the HyperIndex project a player assembled in the Forge. The browser shows exactly these
// files and the server runs exactly these files.
import { chapterById, eventName, eventParams, specFor } from "./chapters.ts";
import { chapterOfPiece, pieceById } from "./pieces.ts";
import type { IndexerFiles, IndexerSpec } from "./types.ts";

export const ENVIO_VERSION = "3.21.0";

/** The one row that holds the answer. */
export const ANSWER_ID = "answer";

/** `startsAtNewest`: from the newest block at the moment it is started, instead of the spec's own block. */
export function generateIndexer(spec: IndexerSpec, { startsAtNewest = false } = {}): IndexerFiles {
  const { contract, measure } = spec;
  const event = eventName(spec.event);
  const piece = spec.piece ? pieceById(spec.piece) : undefined;
  const more = piece?.contracts ?? [];

  const config = `# yaml-language-server: $schema=./node_modules/envio/evm.schema.json
name: ${spec.id}
contracts:
  - name: ${contract.name}
    events:
      - event: "${spec.event}"
${more.map(({ name, event }) => `  - name: ${name}\n    events:\n      - event: "${event}"\n`).join("")}chains:
  - id: ${spec.chainId}
    start_block: ${startsAtNewest ? "latest" : spec.startBlock}${spec.endBlock === undefined ? "" : `\n    end_block: ${spec.endBlock}`}
    contracts:
      - name: ${contract.name}
        address: "${contract.address}"
${more.map(({ name, address }) => `      - name: ${name}\n${address ? `        address: "${address}"\n` : ""}`).join("")}${(piece?.alsoChains ?? [])
    .map(({ id, address }) => `  - id: ${id}\n    start_block: latest\n    contracts:\n      - name: ${contract.name}\n        address: "${address}"\n`)
    .join("")}`;

  const schema =
    measure.kind === "unique"
      ? `type Answer {
  id: ID!
  wallets: Int!
}

type Wallet {
  id: ID!
}
`
      : measure.kind === "sum"
        ? `type Answer {
  id: ID!
  total: BigInt!
}
`
        : `type Answer {
  id: ID!
  count: Int!
}
`;

  const register = (body: string) => `import { indexer } from "envio";

indexer.onEvent(
  { contract: "${contract.name}", event: "${event}" },
  async ({ event, context }) => {
${body}
  },
);
`;

  let handlers: string;
  if (measure.kind === "unique") {
    handlers = register(`    const id = String(event.params.${measure.param});
    const [seen, answer] = await Promise.all([
      context.Wallet.get(id),
      context.Answer.getOrCreate({ id: "${ANSWER_ID}", wallets: 0 }),
    ]);
    if (seen) return;
    context.Wallet.set({ id });
    context.Answer.set({ ...answer, wallets: answer.wallets + 1 });`);
  } else if (measure.kind === "sum") {
    handlers = register(`    const answer = await context.Answer.getOrCreate({ id: "${ANSWER_ID}", total: 0n });
    context.Answer.set({ ...answer, total: answer.total + event.params.${measure.param} });`);
  } else {
    handlers = register(`    const answer = await context.Answer.getOrCreate({ id: "${ANSWER_ID}", count: 0 });
    context.Answer.set({ ...answer, count: answer.count + 1 });`);
  }

  return {
    "config.yaml": config,
    "schema.graphql": piece ? `${schema}\n${piece.schema}` : schema,
    "src/handlers/handlers.ts": handlers,
    ...(piece ? { [`src/handlers/${piece.id}.ts`]: piece.handlers(spec) } : {}),
    "package.json": `${JSON.stringify(
      {
        name: spec.id,
        type: "module",
        private: true,
        scripts: { dev: "envio dev", start: "envio start", codegen: "envio codegen" },
        dependencies: { envio: ENVIO_VERSION },
        devDependencies: { "@types/node": "^26.6.12" },
      },
      null,
      2,
    )}\n`,
    "tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          types: ["node"],
          strict: true,
          noUncheckedIndexedAccess: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["src", "envio-env.d.ts"],
      },
      null,
      2,
    )}\n`,
  };
}

/** A piece is cut for one machine: the right one of its chapter, block for block. */
function assertPieceFits(spec: IndexerSpec, fail: (what: string) => never): void {
  const piece = typeof spec.piece === "string" ? pieceById(spec.piece) : undefined;
  if (!piece) return fail("there is no such piece.");
  const misfit = `${piece.name} doesn't fit this machine.`;
  if (!spec.id.endsWith(`-${piece.id}`)) fail(misfit);
  const chapter = chapterById(chapterOfPiece(piece.id));
  // The Choir fits any contract somebody looks up.
  if (!chapter?.question) return spec.id.startsWith("dyor-") && spec.endBlock !== undefined ? undefined : fail(misfit);
  const { startBlock, ...itsMachine } = specFor(chapter, chapter.question.answer, undefined, true);
  const { startBlock: from, ...machine } = spec;
  const flat = (value: object) => JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  const isSameMachine = flat({ ...machine, contract: flat(machine.contract), measure: flat(machine.measure) }) === flat({ ...itsMachine, contract: flat(itsMachine.contract), measure: flat(itsMachine.measure) });
  if (!isSameMachine || (spec.endBlock !== undefined && from !== startBlock)) fail(misfit);
}

/** Which column of Answer the answer sits in. */
export const answerColumn = (spec: IndexerSpec): string =>
  ({ unique: "wallets", sum: "total", count: "count" })[spec.measure.kind];

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const TYPE = /^(address|bool|string|bytes(\d{1,2})?|u?int(\d{1,3})?)(\[\d*\])*$/;

export class UnsafeSpecError extends Error {}

/**
 * The spec comes from a browser and ends up in a YAML file and a TypeScript file that get run, so
 * nothing passes that is not plainly an address, a name or a number.
 */
export function assertSafeSpec(value: unknown): IndexerSpec {
  const spec = value as IndexerSpec;
  const fail = (what: string): never => {
    throw new UnsafeSpecError(`This indexer can't be built: ${what}`);
  };
  if (typeof spec !== "object" || spec === null) fail("the request is empty.");
  if (typeof spec.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(spec.id)) fail("its id must be lowercase letters, digits and dashes.");
  if (!Number.isSafeInteger(spec.chainId) || spec.chainId < 1) fail("the chain id must be a number.");
  if (!NAME.test(String(spec.contract?.name))) fail("the contract name must be plain letters and digits.");
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(spec.contract?.address))) fail("the address must be 0x and 40 hex digits.");
  if (typeof spec.event !== "string" || spec.event.length > 500 || !/^[A-Za-z_][A-Za-z0-9_]*\([A-Za-z0-9_[\], ]*\)$/.test(spec.event)) {
    fail("the event signature can't be read. Events with tuples aren't supported.");
  }
  const params = eventParams(spec.event);
  for (const param of params) {
    if (!TYPE.test(param.type)) fail(`the event has a parameter of type "${param.type}".`);
    if (!NAME.test(param.name) && !/^_[A-Za-z0-9_]{1,63}$/.test(param.name)) fail("every event parameter needs a name.");
  }
  const { measure } = spec;
  if (measure?.kind !== "count" && measure?.kind !== "unique" && measure?.kind !== "sum") fail("pick what to measure.");
  if (measure.kind !== "count" && !params.some((param) => param.name === measure.param)) fail(`the event has no "${measure.param}".`);
  for (const block of [spec.startBlock, spec.endBlock ?? 0]) {
    if (!Number.isSafeInteger(block) || block < 0) fail("block numbers must be whole numbers.");
  }
  if (spec.piece !== undefined) assertPieceFits(spec, fail);
  return spec;
}
