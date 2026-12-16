// An IDL type that names itself behind a `vec` (a tree, a linked route) is
// decodable, and the runtime decodes it: the handler receives the nested
// values. The generated TypeScript type stops at the first self-reference and
// types it `unknown`, so reading a child's field doesn't type-check.

let idl = `{
  "address": "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  "metadata": {"name": "forest", "version": "0.1.0", "spec": "0.1.0"},
  "instructions": [
    {
      "name": "plant",
      "discriminator": [1, 2, 3, 4, 5, 6, 7, 8],
      "accounts": [],
      "args": [{"name": "tree", "type": {"defined": {"name": "Tree"}}}]
    }
  ],
  "types": [
    {
      "name": "Tree",
      "type": {
        "kind": "struct",
        "fields": [
          {"name": "value", "type": "u8"},
          {"name": "children", "type": {"vec": {"defined": {"name": "Tree"}}}}
        ]
      }
    }
  ]
}`

Vitest.describe("SVM recursive IDL type", () => {
  Vitest.it("types a self-referencing type's children as the type itself", t => {
    t.expect(
      try {
        InternalTestIndexer.fromUserApi(
          ~files=dict{"idls/forest.json": idl},
          ~configYaml=`
name: svm-recursive-idl-type
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Forest
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    idl: idls/forest.json
`,
          ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Forest", instruction: "plant", fields: { instruction: ["args"] } },
  async ({ instruction }) => {
    const firstChildValue: number | undefined = instruction.args.tree.children[0]?.value;
    void firstChildValue;
  },
);
`,
        )->ignore
        "type-checks"
      } catch {
      | JsExn(error) => error->JsExn.message->Option.getOr("")
      },
    ).toBe("type-checks")
  })
})
