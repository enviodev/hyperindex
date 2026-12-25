import { generateIndexer } from "../../shared/generate.ts";
import { pieceById } from "../../shared/pieces.ts";
import type { IndexerSpec } from "../../shared/types.ts";

/** Where `envio init` finds a contract's recipe by itself. For Base, Arbitrum and Optimism it asks for a file instead. */
const CHAINS_IT_KNOWS: Record<number, string> = { 1: "ethereum-mainnet", 137: "polygon", 100: "gnosis" };

/** Makes a new indexer for all the events of a contract that somebody looked up. Null for a machine out of the story, or a chain where it needs more. */
export function initCommand({ id, chainId, contract }: IndexerSpec): string | null {
  const chain = CHAINS_IT_KNOWS[chainId];
  // `Mystery` is what the look-up calls a contract that never showed its recipe, and there is nothing to read then.
  if (!id.startsWith("dyor-") || !chain || contract.name === "Mystery") return null;
  const name = contract.name.toLowerCase();
  return `pnpx envio init contract-import explorer --name ${name} --directory ${name} --blockchain ${chain} --contract-address ${contract.address} --single-contract --all-events`;
}

/** Everything somebody needs to run the machine they built, without the game. */
export function projectToTakeHome(spec: IndexerSpec): Record<string, string> {
  const piece = spec.piece ? pieceById(spec.piece) : undefined;
  // The game's block is old by the time somebody opens the crate, and a free token would be busy with the days between.
  const startsAtNewest = spec.endBlock === undefined;
  const command = initCommand(spec);
  const { "config.yaml": config, "schema.graphql": schema, ...files } = generateIndexer(spec, { startsAtNewest }) as Record<string, string>;
  return {
    "README.md": `# ${spec.id}

You built this in Probably Nothing, the game with the toy train. It is a real indexer: it reads \`${spec.contract.name}\` straight off the chain
and keeps what it finds in a database of yours.

You need [Node.js](https://nodejs.org) 22.15 or newer, [Docker](https://www.docker.com) running (that is where the database lives),
and a free token from <https://envio.dev/app/api-tokens>, pasted into the \`.env\` file here. A free token works for 14 days, so get it when you're ready.
On Windows, do all of this in [WSL](https://learn.microsoft.com/windows/wsl/install). Then:

\`\`\`sh
npm install
npm run dev
\`\`\`

Your answer appears in the \`Answer\` table at <http://localhost:8080>. The password is \`testing\`. Very secure.
${startsAtNewest ? "It starts at the newest block there is and never stops, so the answer begins at nothing and grows while you watch.\n" : ""}
## What is in the box

- \`config.yaml\`: what to read, and from where.
- \`schema.graphql\`: what to remember.
- \`src/handlers/handlers.ts\`: what to do with each thing it reads.
${piece ? `- \`src/handlers/${piece.id}.ts\`: ${piece.name}. ${piece.plain} Grown-ups call it [${piece.feature}](${piece.docs}).\n` : ""}${command ? `
## All of its events

This one counts one kind of event. For an indexer with every event of \`${spec.contract.name}\`, install [pnpm](https://pnpm.io/installation) and type this somewhere else:

\`\`\`sh
${command}
\`\`\`
` : ""}
More at <https://docs.envio.dev>. Probably something.
`,
    "config.yaml": config!,
    "schema.graphql": schema!,
    ...files,
    ".env": "# A free one: https://envio.dev/app/api-tokens. It is yours, so don't show it to anybody.\nENVIO_API_TOKEN=\n",
    ".gitignore": "node_modules\n.envio\nenvio-env.d.ts\n.env\n",
  };
}
