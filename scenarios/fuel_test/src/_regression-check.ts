// Regression guards for the public TypeScript surface of event-level
// `where.block` filters. CodeRabbit caught a class of bug on PR #1131
// where `FuelOnEventWhere` was aliased to `EvmOnEventWhere`, bypassing
// `FuelOnEventWhereFilter` and quietly typing Fuel users against EVM's
// `block.number` shape. Keep these checks next to a real handler file so
// they run under the project's normal `tsc --noEmit` gate.
import type {
  EvmOnEventWhere,
  EvmOnEventWhereFilter,
  FuelOnEventWhere,
  FuelOnEventWhereFilter,
} from "envio";

// Filter-shape invariant: Fuel's block key is `height`, EVM's is `number`.
// Catches a field rename / swap in `index.d.ts`.
type _FuelBlockKeys = keyof NonNullable<FuelOnEventWhereFilter["block"]>;
type _EvmBlockKeys = keyof NonNullable<EvmOnEventWhereFilter<{}>["block"]>;
const _fuelHeight: "height" extends _FuelBlockKeys ? true : false = true;
const _fuelNoNumber: "number" extends _FuelBlockKeys ? false : true = true;
const _evmNumber: "number" extends _EvmBlockKeys ? true : false = true;
const _evmNoHeight: "height" extends _EvmBlockKeys ? false : true = true;
void _fuelHeight; void _fuelNoNumber; void _evmNumber; void _evmNoHeight;

// Wrapper-alias guard: the two ecosystems' wrappers must NOT be mutually
// assignable. If `FuelOnEventWhere = EvmOnEventWhere` sneaks back in,
// their component filters collapse to the same structural type and this
// asymmetry check flips to `true`.
type _FuelAssignableToEvm = FuelOnEventWhere<"C"> extends EvmOnEventWhere<{}, "C"> ? true : false;
type _EvmAssignableToFuel = EvmOnEventWhere<{}, "C"> extends FuelOnEventWhere<"C"> ? true : false;
const _fuelNotEvm: _FuelAssignableToEvm = false;
const _evmNotFuel: _EvmAssignableToFuel = false;
void _fuelNotEvm; void _evmNotFuel;
