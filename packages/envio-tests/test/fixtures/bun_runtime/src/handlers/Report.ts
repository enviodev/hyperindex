import { writeFileSync } from "fs";
import { BigDecimal } from "envio";
// The project's own `bignumber.js`, which envio redirects to its BigDecimal.
import BigNumber from "bignumber.js";
// A dependency that imports `bignumber.js` itself, and keeps the npm package.
import { quote } from "price-feed";
// The imports `test/fixtures/ts_loader` checks under Node: extensionless, a
// `.js` spelling of a `.ts` sibling, JSON without an import attribute, a
// `.js` sibling, `dup.ts` winning over `dup.js`, and a library without
// `"type": "module"`.
import { contractName } from "../../../ts_loader/names";
import { eventName } from "../../../ts_loader/events.js";
import labels from "../../../ts_loader/labels.json";
import { label } from "../../../ts_loader/format";
import { source } from "../../../ts_loader/dup.js";
import { scope } from "../../../ts_loader_lib/index.js";

// Not erasable syntax.
enum Direction {
  In = "in",
}

const logged = (_target: object, _key: string, descriptor: PropertyDescriptor) => descriptor;

class Counter {
  @logged
  count() {
    return 1;
  }
}

const reportFile = process.env["ENVIO_TEST_REPORT"];
if (reportFile === undefined) throw new Error("Set ENVIO_TEST_REPORT to where the report goes");
writeFileSync(
  reportFile,
  JSON.stringify({
    imports: `${contractName}.${eventName}:${label(labels[Direction.In])}:${source}:${scope}`,
    decoratedCount: new Counter().count(),
    projectBigNumberIsEnvioBigDecimal: new BigNumber(1) instanceof BigDecimal,
    dependencyBigNumberIsEnvioBigDecimal: quote("1") instanceof BigDecimal,
  }),
);
// Holds the run here: the report is all the test reads.
await new Promise(() => {});
