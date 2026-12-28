// What the function of an effect gets as `context`, and where a call of one belongs.

let effectContextPrototype = %raw(`Object.create(null)`)
Utils.Object.defineProperty(
  effectContextPrototype,
  "log",
  {
    // Wrap with toMethod so `this` binds to the EffectContext instance.
    get: Utils.toMethod(() =>
      %raw(`this`)->RunScope.effectRunOf->RunScope.effectLogger->Logger.asContextLog
    ),
  },
)
%%raw(`
// Top-level so the getter is created once, not per context. \`this\` is the
// EffectContext instance; only cross-chain contexts install it.
function throwCrossChainChainAccess() {
  throw new Error('context.chain is not available on the cross-chain effect "' + this._effectName + '". Set \`crossChain: false\` in its options to scope the effect to a single chain, then read context.chain.id.');
}
var crossChainChainDescriptor = { get: throwCrossChainChainAccess, enumerable: true };
var EffectContext = function(chainId, effectName, defaultShouldCache, callEffect) {
  this.effect = callEffect;
  this.cache = defaultShouldCache;
  if (chainId === undefined) {
    // Cross-chain: reading context.chain throws, via the shared getter.
    Object.defineProperty(this, "_effectName", { value: effectName });
    Object.defineProperty(this, "chain", crossChainChainDescriptor);
  } else {
    this.chain = { id: chainId };
  }
};
EffectContext.prototype = effectContextPrototype;
`)

@new
external newEffectContext: (
  ~chainId: option<ChainId.t>,
  ~effectName: string,
  ~defaultShouldCache: bool,
  ~callEffect: (Internal.effect, Internal.effectInput) => promise<Internal.effectOutput>,
) => Internal.effectContext = "EffectContext"

let makeEffectContext = (~chainId, ~effectName, ~defaultShouldCache, ~callEffect) =>
  newEffectContext(~chainId, ~effectName, ~defaultShouldCache, ~callEffect)

// An effect that didn't state a scope follows the config: cross-chain by
// default, per-chain under `disable_default_cross_chain`.
let isCrossChain = (hostState, effect: Internal.effect) =>
  effect.crossChain->Option.getOr((hostState->HostState.config).defaultCrossChain)

let deliveryResult: promise<Internal.effectOutput> = Promise.resolve(%raw(`undefined`))

// A delivery is saved with the handler's block and sent once that commits, so
// the call returns nothing and starts nothing. Only the run that is stored
// saves it.
let callDelivery = (
  hostState,
  ~chainId,
  ~block,
  ~isRollbackBoundary,
  ~onStored: (unit => unit) => unit,
  ~caller: option<Internal.effect>,
  effect: Internal.effect,
  input: Internal.effectInput,
) => {
  switch caller {
  | Some(callerEffect) =>
    JsError.throwWithMessage(
      `The effect "${callerEffect.name}" cannot call "${effect.name}", an effect with mode "${EffectOptions.deliveryMode}": an effect's function also runs ahead of time, before anything is committed. Return the value from "${callerEffect.name}" and call "${effect.name}" from the handler.`,
    )
  | None => ()
  }

  // Saved under its effect's id, which storage gave each effect the handler
  // files created as the run started. A run that sends nothing has no ids.
  let effectId = hostState->HostState.effectIdOf(effect)
  if hostState->HostState.runsDeliveries && effectId->Option.isNone {
    JsError.throwWithMessage(
      `The effect "${effect.name}" was created after the indexer started, so its deliveries can't be saved. Create every effect with mode "${EffectOptions.deliveryMode}" at the top level of a handler file.`,
    )
  }
  let inputJson = input->S.reverseConvertToJsonStringOrThrow(effect.input)
  effectId->Option.forEach(effectId =>
    onStored(() =>
      hostState->HostState.queueDelivery({
        effectId,
        chainId,
        block,
        isRollbackBoundary,
        inputJson,
      })
    )
  )
  deliveryResult
}

// Where the effect's outputs are kept when it is called for an event of the chain.
let scopeOf = (hostState, effect, ~caller: option<Internal.effect>, ~chainId) =>
  switch caller {
  | _ if hostState->isCrossChain(effect) => Internal.CrossChain
  | Some(callerEffect) if hostState->isCrossChain(callerEffect) =>
    // A cross-chain effect isn't tied to a single chain, so it has no chain
    // to resolve a chain-scoped child against. Reject before any cache work.
    JsError.throwWithMessage(
      `The cross-chain effect "${callerEffect.name}" cannot call the chain-scoped effect "${effect.name}", because a cross-chain effect isn't tied to a single chain. Make "${effect.name}" cross-chain (\`crossChain: true\`), or make "${callerEffect.name}" chain-scoped (\`crossChain: false\`).`,
    )
  | _ => Chain(chainId)
  }
