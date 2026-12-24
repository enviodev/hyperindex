import { generateIndexer } from "../../shared/generate.ts";
import { pieceById } from "../../shared/pieces.ts";
import type { IndexerSpec } from "../../shared/types.ts";

/** Everything somebody needs to run the machine they built, without the game. */
export function projectToTakeHome(spec: IndexerSpec): Record<string, string> {
  const piece = spec.piece ? pieceById(spec.piece) : undefined;
  const { "config.yaml": config, "schema.graphql": schema, ...files } = generateIndexer(spec) as Record<string, string>;
  return {
    "README.md": `# ${spec.id}

You built this on a toy railway. It is a real indexer: it reads \`${spec.contract.name}\` straight off the chain
and keeps what it finds in a database of yours.

You need [Node.js](https://nodejs.org) 22.15 or newer, [Docker](https://www.docker.com) running (that is where the database lives),
and a free token from <https://envio.dev/app/api-tokens>, pasted into the \`.env\` file here. Then:

\`\`\`sh
npm install
npm run dev
\`\`\`

Your answer appears in the \`Answer\` table at <http://localhost:8080>. The password is \`testing\`. Very secure.

## What is in the box

- \`config.yaml\`: what to read, and from where.
- \`schema.graphql\`: what to remember.
- \`src/handlers/handlers.ts\`: what to do with each thing it reads.
${piece ? `- \`src/handlers/${piece.id}.ts\`: ${piece.name}. ${piece.plain} Grown-ups call it [${piece.feature}](${piece.docs}).\n` : ""}
More at <https://docs.envio.dev>. Probably something.
`,
    "config.yaml": config!,
    "schema.graphql": schema!,
    ...files,
    ".env": "# A free one: https://envio.dev/app/api-tokens. It is yours, so don't show it to anybody.\nENVIO_API_TOKEN=\n",
    ".gitignore": "node_modules\n.envio\nenvio-env.d.ts\n.env\n",
  };
}
