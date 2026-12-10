// A project's own `import BigNumber from "bignumber.js"` is envio's BigDecimal:
// TsModuleHooks.mjs redirects it at runtime, and this ambient declaration, which
// TypeScript prefers over the installed package's types, does it for types.
declare module "bignumber.js" {
  import { BigDecimal } from "envio";
  export default BigDecimal;
  export { BigDecimal as BigNumber };
}
