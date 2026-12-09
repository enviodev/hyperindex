import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  buildRegisteredManifest,
  createResolver,
  defineEnum,
  defineInput,
  defineType,
  S,
} from "envio";
import { buildManifest } from "envio/src/resolvers/manifest.js";
import {
  ACTIONS_HANDLER,
  buildActions,
  GENERATED_HEADER,
  renderActionsFile,
} from "envio/src/resolvers/actionsFile.js";

// The YAML parser envio renders with: a dependency of envio, not of this
// package, so it is resolved from there.
const { parse } = createRequire(createRequire(import.meta.url).resolve("envio/package.json"))(
  "yaml"
) as { parse: (text: string) => unknown };

// The manifest turned into the actions file envio-serve reads. Pure: manifest
// in, object out, no I/O.
//
// The manifest here is built from real declarations rather than written by
// hand. A hand-written one can disagree with what the manifest builder
// actually emits, and then the actions are only correct against a manifest
// that never exists.

const Period = defineEnum("Period", ["Day", "Week"]);
const Bucket = defineType("Bucket", {
  label: S.string,
  pnl: S.bigint,
  note: S.optional(S.string),
});

const Where = defineInput("AccountPnlWhereInput", {
  account: S.string,
  minCapital: S.optional(S.bigint),
});

createResolver({
  name: "accountPnl",
  description: "PnL per bucket",
  args: { where: Where, period: S.optional(Period) },
  output: S.array(Bucket),
  timeoutMs: 30_000,
  handler: async () => [],
});

createResolver({
  name: "referralCodeUpdates",
  output: S.optional(S.string),
  private: true,
  timeoutMs: 5_000,
  handler: async () => undefined,
});

// The old spelling of `private`, kept as an alias.
createResolver({
  name: "adminStats",
  output: S.string,
  admin: true,
  timeoutMs: 1_500,
  handler: async () => "",
});

const { manifest } = buildRegisteredManifest();

const HANDLER = "{{RESOLVERS_URL}}/hasura-action";

const errorOf = (build: () => unknown) => {
  try {
    build();
    return "built";
  } catch (error) {
    return (error as Error).message;
  }
};

describe("manifest -> actions file", () => {
  it("becomes actions and custom types", () => {
    expect(buildActions(manifest)).toEqual({
      actions: [
        {
          name: "accountPnl",
          definition: {
            type: "query",
            handler: HANDLER,
            arguments: [
              { name: "where", type: "AccountPnlWhereInput!" },
              { name: "period", type: "Period" },
            ],
            output_type: "[Bucket!]!",
            timeout: 31,
            forward_client_headers: false,
          },
          comment: "PnL per bucket",
          permissions: [{ role: "public" }],
        },
        {
          name: "referralCodeUpdates",
          definition: {
            type: "query",
            handler: HANDLER,
            arguments: [],
            output_type: "String",
            timeout: 6,
            forward_client_headers: true,
          },
          permissions: [{ role: "public" }],
        },
        {
          name: "adminStats",
          definition: {
            type: "query",
            handler: HANDLER,
            arguments: [],
            output_type: "String!",
            timeout: 3,
            forward_client_headers: true,
          },
          permissions: [{ role: "public" }],
        },
      ],
      custom_types: {
        scalars: [{ name: "BigInt" }],
        enums: [{ name: "Period", values: [{ value: "Day" }, { value: "Week" }] }],
        input_objects: [
          {
            name: "AccountPnlWhereInput",
            fields: [
              { name: "account", type: "String!" },
              { name: "minCapital", type: "BigInt" },
            ],
          },
        ],
        objects: [
          {
            name: "Bucket",
            fields: [
              { name: "label", type: "String!" },
              { name: "pnl", type: "BigInt!" },
              { name: "note", type: "String" },
            ],
          },
        ],
      },
    });
  });

  // Serve fills the variable in; nothing about the project can change it.
  it("posts every action to the fixed resolvers handler", () => {
    expect([
      ACTIONS_HANDLER,
      buildActions(manifest).actions.map((action: any) => action.definition.handler),
    ]).toEqual([HANDLER, [HANDLER, HANDLER, HANDLER]]);
  });

  // Absent means mutation, and serve serves query actions only.
  it("declares every action as a query", () => {
    const { actions } = buildActions(manifest);
    expect(actions.map((action: any) => [action.name, action.definition.type])).toEqual([
      ["accountPnl", "query"],
      ["referralCodeUpdates", "query"],
      ["adminStats", "query"],
    ]);
  });

  // Without the grant serve hides the field, and then there is nothing for the
  // key check to run against. Being routable is not being reachable.
  it("grants every action to public, private ones included", () => {
    const { actions } = buildActions(manifest);
    expect(
      actions.map((action: any) => [
        action.name,
        manifest.resolvers.find((r: any) => r.name === action.name).private,
        action.permissions,
      ])
    ).toEqual([
      ["accountPnl", undefined, [{ role: "public" }]],
      ["referralCodeUpdates", true, [{ role: "public" }]],
      ["adminStats", true, [{ role: "public" }]],
    ]);
  });

  // A private resolver checks the caller's key itself, so the caller's headers
  // must survive the hop; a public one has no use for them. The `admin` alias
  // is private too.
  it("forwards client headers for private resolvers only", () => {
    const { actions } = buildActions(manifest);
    expect(
      actions.map((action: any) => [action.name, action.definition.forward_client_headers])
    ).toEqual([
      ["accountPnl", false],
      ["referralCodeUpdates", true],
      ["adminStats", true],
    ]);
  });

  // There is no shared secret, and naming any header would replace serve's
  // default ignore list wholesale.
  it("never writes a headers block or an ignore list", () => {
    const { actions } = buildActions(manifest);
    expect(
      actions.map((action: any) => [
        "headers" in action.definition,
        "ignored_client_headers" in action.definition,
        "headers" in action,
      ])
    ).toEqual([
      [false, false, false],
      [false, false, false],
      [false, false, false],
    ]);
  });

  // The resolver's `timeoutMs` bounds only its queries. Acquiring a connection,
  // parsing arguments and serializing the result spend the action's budget
  // without spending the resolver's, so equal deadlines would let serve abort
  // a request the resolver still considers live. Whole seconds, rounded up.
  it("gives the action's timeout headroom over the resolver's query timeout", () => {
    const timeouts = [1, 999, 1_000, 1_001, 1_500, 5_000, 30_000];
    const { actions } = buildActions(
      buildManifest(
        timeouts.map((timeoutMs) => ({
          name: `t${timeoutMs}`,
          args: {},
          output: S.string,
          timeoutMs,
        }))
      )
    );
    expect(
      actions.map((action: any) => [action.name, action.definition.timeout])
    ).toEqual([
      ["t1", 2],
      ["t999", 2],
      ["t1000", 2],
      ["t1001", 3],
      ["t1500", 3],
      ["t5000", 6],
      ["t30000", 31],
    ]);
  });

  // serve refuses to start on an action returning an enum; said here instead,
  // with the resolver's name, at whatever nesting the result has.
  it("refuses a resolver whose result is a custom enum", () => {
    const Side = defineEnum("Side", ["Buy", "Sell"]);
    const declare = (output: unknown) =>
      buildManifest([{ name: "side", args: {}, output, timeoutMs: 1000 }]);
    expect({
      refused: [
        errorOf(() => buildActions(declare(Side))),
        errorOf(() => buildActions(declare(S.optional(Side)))),
        errorOf(() => buildActions(declare(S.array(Side)))),
      ],
      // An enum as an argument is fine.
      asArgument: errorOf(() =>
        buildActions(
          buildManifest([
            { name: "bySide", args: { side: Side }, output: S.string, timeoutMs: 1000 },
          ])
        )
      ),
    }).toEqual({
      refused: Array(3).fill(
        "Resolver 'side' returns the enum 'Side'. An action's result must be an object or a scalar: return S.string, or wrap the value in a defineType object."
      ),
      asArgument: "built",
    });
  });

  it("refuses a custom scalar that shadows a built-in one", () => {
    expect(
      ["String", "Int", "Float", "Boolean", "ID", "BigInt"].map((name) =>
        errorOf(() => buildActions({ ...manifest, types: [{ kind: "scalar", name }] }))
      )
    ).toEqual([
      "Custom scalar 'String' collides with a GraphQL built-in scalar.",
      "Custom scalar 'Int' collides with a GraphQL built-in scalar.",
      "Custom scalar 'Float' collides with a GraphQL built-in scalar.",
      "Custom scalar 'Boolean' collides with a GraphQL built-in scalar.",
      "Custom scalar 'ID' collides with a GraphQL built-in scalar.",
      "built",
    ]);
  });

  it("refuses a manifest it cannot represent rather than emitting a partial one", () => {
    expect(
      errorOf(() => buildActions({ ...manifest, types: [{ kind: "union", name: "Weird" }] }))
    ).toEqual("Cannot express manifest type 'Weird' of kind 'union' as a custom type.");
  });
});

describe("renderActionsFile", () => {
  it("renders YAML that reads back as the same document, under a do-not-edit header", () => {
    const doc = buildActions(manifest);
    const text = renderActionsFile(doc);
    expect([
      text.startsWith("# Generated by envio from the resolver code"),
      text.startsWith(GENERATED_HEADER),
      parse(text),
    ]).toEqual([true, true, doc]);
  });

  // Long descriptions stay on one line rather than being folded, so an
  // unrelated change does not reflow them in the committed file.
  it("renders the exact bytes envio-serve is given", () => {
    expect(
      renderActionsFile(
        buildActions(
          buildManifest([
            {
              name: "longComment",
              description: "x ".repeat(60).trim(),
              args: {},
              output: S.string,
              timeoutMs: 1000,
            },
          ])
        )
      )
    ).toEqual(`# Generated by envio from the resolver code. Do not edit by hand:
# \`envio codegen\` rewrites it whenever a resolver changes. Commit the result.
actions:
  - name: longComment
    definition:
      type: query
      handler: "{{RESOLVERS_URL}}/hasura-action"
      arguments: []
      output_type: String!
      timeout: 2
      forward_client_headers: false
    comment: ${"x ".repeat(60).trim()}
    permissions:
      - role: public
custom_types:
  scalars: []
  enums: []
  input_objects: []
  objects: []
`);
  });

  it("is deterministic", () => {
    const doc = buildActions(manifest);
    expect(renderActionsFile(doc)).toBe(
      renderActionsFile(buildActions(buildRegisteredManifest().manifest))
    );
  });
});
