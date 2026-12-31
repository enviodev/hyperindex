/**
 * Reads the finished text of a fragment shader, as a graphics card gets it, and says what one dot of it can cost at most: how often which texture is read.
 * It also finds what a card may get wrong: whatever compares a dot with its neighbours (`fwidth`, or a texture that chooses how sharp it is by itself)
 * has no meaning where the neighbours go another way. It goes by the text alone, so both arms of a choice inside a sum are counted.
 */
import * as THREE from "three";
import "../../src/engine/raytrace-surface.ts";

// ---- The finished text ----

export type Defines = Readonly<Record<string, string | number | boolean>>;
/** What three writes into a text as numbers. */
export interface LampCounts {
  hemispheres?: number;
  points?: number;
  pointShadows?: number;
  spots?: number;
  spotShadows?: number;
  suns?: number;
}
const withIncludes = (text: string): string => text.replace(/^[ \t]*#include +<([\w/.]+)>/gm, (_, name: string) => {
  const chunk = (THREE.ShaderChunk as Record<string, string>)[name];
  if (chunk === undefined) throw new Error(`Three has no shader chunk "${name}".`);
  return withIncludes(chunk);
});
const UNROLLED = /#pragma unroll_loop_start\s+for\s*\(\s*int\s+i\s*=\s*(\d+)\s*;\s*i\s*<\s*(\d+)\s*;\s*i\s*\+\+\s*\)\s*{([\s\S]+?)}\s+#pragma unroll_loop_end/g;
function withLamps(text: string, { hemispheres = 0, points = 0, pointShadows = 0, spots = 0, spotShadows = 0, suns = 0 }: LampCounts): string {
  const counts: Record<string, number> = { HEMI_LIGHTS: hemispheres, POINT_LIGHTS: points, POINT_LIGHT_SHADOWS: pointShadows, SPOT_LIGHTS: spots, SPOT_LIGHT_SHADOWS: spotShadows, SPOT_LIGHT_COORDS: spotShadows, DIR_LIGHTS: suns, DIR_LIGHT_SHADOWS: suns };
  return text.replace(/\bNUM_(\w+)\b/g, (_, of: string) => String(counts[of] ?? 0))
    .replace(UNROLLED, (_, from: string, to: string, body: string) => Array.from({ length: Number(to) - Number(from) }, (_, i) => body.replace(/\[\s*i\s*\]/g, `[ ${Number(from) + i} ]`).replace(/UNROLLED_LOOP_INDEX/g, String(Number(from) + i))).join(""));
}

interface Macro {
  params: readonly string[] | null;
  body: string;
}
function expanded(text: string, macros: ReadonlyMap<string, Macro>, inside: readonly string[] = []): string {
  const word = /[A-Za-z_]\w*|\d[\w.]*/g;
  let [out, done] = ["", 0];
  for (let found = word.exec(text); found; found = word.exec(text)) {
    const [name] = found, macro = macros.get(name);
    if (!macro || inside.includes(name)) continue;
    let [{ body }, end] = [macro, word.lastIndex];
    if (macro.params) {
      const open = /^\s*\(/.exec(text.slice(end));
      if (!open) continue;
      const args = [""];
      let depth = 1;
      for (end += open[0].length; depth > 0; end++) {
        const letter = text[end]!;
        depth += letter === "(" ? 1 : letter === ")" ? -1 : 0;
        if (letter === "," && depth === 1) args.push("");
        else if (depth > 0) args[args.length - 1] += letter;
      }
      body = body.replace(/[A-Za-z_]\w*/g, (one) => args[macro.params!.indexOf(one)]?.trim() ?? one);
    }
    out += text.slice(done, found.index) + expanded(body, macros, [...inside, name]);
    done = word.lastIndex = end;
  }
  return out + text.slice(done);
}
function holds(condition: string, macros: ReadonlyMap<string, Macro>): boolean {
  const known = condition.replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (_, one: string, other: string) => String(Number(macros.has(one ?? other))));
  return Boolean(new Function(`return ${expanded(known, macros).replace(/[A-Za-z_]\w*/g, "0")};`)());
}
/** Every `#include`, `#define` and `#if` is done, and every row of lamps is written out. */
export function finishedText(source: string, defines: Defines = {}, lamps: LampCounts = {}): string {
  const macros = new Map<string, Macro>(Object.entries(defines).flatMap(([name, value]) => (value === false ? [] : [[name, { params: null, body: value === true ? "" : String(value) }] as const])));
  const text = withLamps(withIncludes(source), lamps).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "").replace(/\\\n/g, " ");
  const ifs: { isOn: boolean; wasOn: boolean }[] = [], isOn = () => ifs.every((one) => one.isOn);
  let [out, waiting] = ["", ""];
  const flush = () => ([out, waiting] = [out + expanded(waiting, macros), ""]);
  for (const line of text.split("\n")) {
    const directive = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
    if (!directive) {
      if (isOn()) waiting += `${line}\n`;
      continue;
    }
    const [, what, rest = ""] = directive;
    flush();
    if (what === "ifdef" || what === "ifndef" || what === "if") {
      const now = isOn() && (what === "if" ? holds(rest, macros) : macros.has(rest.trim()) === (what === "ifdef"));
      ifs.push({ isOn: now, wasOn: now || !isOn() });
    } else if (what === "elif" || what === "else") {
      const last = ifs.at(-1)!;
      last.isOn = !last.wasOn && (what === "else" || holds(rest, macros));
      last.wasOn ||= last.isOn;
    } else if (what === "endif") ifs.pop();
    else if (isOn() && what === "undef") macros.delete(rest.trim());
    else if (isOn() && what === "define") {
      const [, name, params, body = ""] = /^(\w+)(\([^)]*\))?\s*(.*)$/.exec(rest)!;
      macros.set(name!, { params: params ? params.slice(1, -1).split(",").map((one) => one.trim()) : null, body });
    }
  }
  flush();
  return out;
}

const LIBRARY: Readonly<Record<string, keyof typeof THREE.ShaderLib>> = { MeshStandardMaterial: "standard", MeshPhysicalMaterial: "physical", MeshBasicMaterial: "basic", MeshLambertMaterial: "lambert", MeshPhongMaterial: "phong", PointsMaterial: "points", LineBasicMaterial: "basic", SpriteMaterial: "sprite" };
/** What a material of a scene is drawn with, before anything is put into it. As far as it is about what is read, three says the same before a shader. */
export function sourceOf(material: THREE.Material): { text: string; defines: Defines; isOurs: boolean } {
  const { defines, map, normalMap, side, alphaTest, transparent, fog, alphaToCoverage, flatShading, type } = material as THREE.MeshStandardMaterial;
  if (material instanceof THREE.ShaderMaterial) return { text: material.fragmentShader, defines: defines as Defines ?? {}, isOurs: true };
  const kind = LIBRARY[type];
  if (!kind) throw new Error(`Nobody has said here which shader of three a ${type} has.`);
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: THREE.ShaderLib[kind]!.fragmentShader };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  const maps = Object.entries(material).flatMap(([name, value]) => (value instanceof THREE.Texture ? [[`USE_${name.toUpperCase()}`, true]] : [])), isLit = kind === "standard" || kind === "physical";
  return { isOurs: false, text: shader.fragmentShader, defines: {
    ...(defines as Defines), ...Object.fromEntries(maps), USE_UV: Boolean(map), USE_NORMALMAP_TANGENTSPACE: Boolean(normalMap), USE_SHADOWMAP: true, SHADOWMAP_TYPE_PCF: true, USE_FOG: Boolean(fog), FOG_EXP2: Boolean(fog), DOUBLE_SIDED: side === THREE.DoubleSide,
    USE_ALPHATEST: alphaTest > 0, OPAQUE: !transparent, ALPHA_TO_COVERAGE: alphaToCoverage, FLAT_SHADED: Boolean(flatShading), ...(isLit ? { USE_ENVMAP: true, ENVMAP_TYPE_PMREM: true, ENVMAP_MODE_REFLECTION: true, ENVMAP_MAX_LOD: "8.0", ENVMAP_SIZE: "256.0" } : {}),
  } };
}

// ---- What it is made of ----

type Tokens = readonly string[];
type Statement =
  | { kind: "block"; body: Statement[] }
  | { kind: "if"; asks: Tokens; then: Statement; other: Statement | null }
  | { kind: "loop"; begins: Statement; asks: Tokens; goesOn: Tokens; body: Statement }
  | { kind: "leaves"; word: string }
  | { kind: "does"; tokens: Tokens; returns: boolean };
interface Parameter {
  name: string;
  isOut: boolean;
}
interface Known {
  name: string;
  params: Parameter[];
  body: Statement;
}
const NAME = /^[A-Za-z_]\w*$/;
const QUALIFIER = /^(?:const|uniform|varying|attribute|in|out|inout|flat|smooth|centroid|highp|mediump|lowp|invariant)$/;
/** One that has been read, to be asked. */
export interface Finished {
  functions: Map<string, Known[]>;
  /** Other for each dot. */
  varying: Set<string>;
  /** Written by a function without being given to it. */
  globals: Set<string>;
}
export function readFinished(text: string): Finished {
  const tokens: Tokens = text.match(/(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|0x[\da-fA-F]+u?|\d+u?|[A-Za-z_]\w*|<<=|>>=|\+\+|--|[-+*/%<>=!&|^]=|&&|\|\||\^\^|<<|>>|\S/g) ?? [];
  const functions = new Map<string, Known[]>(), varying = new Set(["gl_FragCoord", "gl_FrontFacing", "gl_PointCoord"]), globals = new Set<string>();
  let at = 0;
  const until = (end: string): Tokens => {
    const from = at;
    for (let depth = 0; ; at++) {
      const token = tokens[at];
      if (token === undefined) throw new Error(`There is no "${end}" after "${tokens.slice(from, from + 12).join(" ")}".`);
      if (depth === 0 && token === end) return tokens.slice(from, at++);
      depth += "([{".includes(token) ? 1 : ")]}".includes(token) ? -1 : 0;
    }
  };
  const inBrackets = (): Tokens => {
    at++;
    return until(")");
  };
  const statement = (): Statement => {
    const token = tokens[at]!;
    if (token === "{") {
      at++;
      const body: Statement[] = [];
      while (tokens[at] !== "}") body.push(statement());
      at++;
      return { kind: "block", body };
    }
    if (token === "if") {
      at++;
      const asks = inBrackets(), then = statement();
      if (tokens[at] !== "else") return { kind: "if", asks, then, other: null };
      at++;
      return { kind: "if", asks, then, other: statement() };
    }
    if (token === "for") {
      at += 2;
      const begins = statement(), asks = until(";"), goesOn = until(")");
      return { kind: "loop", begins, asks, goesOn, body: statement() };
    }
    if (token === "break" || token === "continue" || token === "discard") {
      at += 2;
      return { kind: "leaves", word: token };
    }
    if (token === "while" || token === "do" || token === "switch") throw new Error(`Nobody has taught this what "${token}" costs.`);
    const returns = token === "return";
    if (returns) at++;
    return { kind: "does", tokens: until(";"), returns };
  };
  while (at < tokens.length) {
    const from = at;
    while (!["(", ";", "{", "="].includes(tokens[at] ?? ";")) at++;
    const head = tokens.slice(from, at);
    if (tokens[at] === "(" && head[0] === "layout") {
      inBrackets();
      continue;
    }
    if (tokens[at] === "(") {
      const name = head.at(-1)!, params = split(inBrackets(), ",").filter((param) => param.length > 0 && param[0] !== "void").map((param) => {
        const said = param.filter((token) => QUALIFIER.test(token)), [, named = "", ...rest] = param.filter((token) => !QUALIFIER.test(token));
        if (rest.length > 0 && rest[0] !== "[") throw new Error(`"${param.join(" ")}" is no parameter that is known here.`);
        return { name: named, isOut: said.includes("out") || said.includes("inout") };
      });
      if (tokens[at] === ";") at++;
      else functions.set(name, [...(functions.get(name) ?? []), { name, params, body: statement() }]);
      continue;
    }
    // A struct has a body, and everything else ends here.
    if (tokens[at] === "{") {
      at++;
      until("}");
    }
    until(";");
    if (head[0] === "precision" || head[0] === "struct") continue;
    for (const [i, name] of split(head, ",").entries()) {
      const plain = name.filter((token) => !QUALIFIER.test(token)), named = plain[i === 0 ? 1 : 0];
      if (named === undefined) continue;
      if (head.includes("varying") || head.includes("in")) varying.add(named);
      else if (!head.includes("uniform") && !head.includes("const")) globals.add(named);
    }
  }
  return { functions, varying, globals };
}
/** At commas, or whatever it is, that are in no brackets. */
function split(tokens: Tokens, by: string): Tokens[] {
  const parts: string[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    depth += "([{".includes(token) ? 1 : ")]}".includes(token) ? -1 : 0;
    if (depth === 0 && token === by) parts.push([]);
    else parts.at(-1)!.push(token);
  }
  return parts;
}
interface Call {
  name: string;
  args: Tokens[];
  /** What was asked on the way to it, inside of its own sum. */
  after: Tokens[];
}
function callsIn(tokens: Tokens, after: Tokens[] = []): Call[] {
  const calls: Call[] = [];
  // In `a ? b : c` nobody goes to b and c but by a, which begins after the last `=`.
  const asks = split(tokens, "?");
  if (asks.length > 1) {
    const before = asks[0]!, begins = before.findLastIndex((token) => /^[-+*/]?=$/.test(token)) + 1;
    return [...callsIn(before, after), ...callsIn(tokens.slice(before.length + 1), [...after, before.slice(begins)])];
  }
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "(") continue;
    let [end, depth] = [i + 1, 1];
    for (; depth > 0; end++) depth += tokens[end] === "(" ? 1 : tokens[end] === ")" ? -1 : 0;
    const inside = tokens.slice(i + 1, end - 1), args = split(inside, ","), name = tokens[i - 1];
    if (name && NAME.test(name)) calls.push({ name, args: inside.length === 0 ? [] : args, after });
    for (const arg of args) calls.push(...callsIn(arg, after));
    i = end - 1;
  }
  return calls;
}
const rootOf = (arg: Tokens | undefined): string => arg?.find((token) => NAME.test(token)) ?? "";
const READS = /^(?:texture|texture2D|textureCube|textureLod|texture2DLodEXT|textureGrad|texelFetch|textureProj)$/;

// ---- What a dot reads ----

/** How many times each texture is read, by its name in the shader. */
export type Reads = Readonly<Record<string, number>>;
export const sumOf = (reads: Reads, of: (texture: string) => boolean = () => true): number => Object.entries(reads).reduce((sum, [name, times]) => sum + (of(name) ? times : 0), 0);
const added = (one: Reads, other: Reads, times = 1): Reads => {
  const sum: Record<string, number> = { ...one };
  for (const [name, many] of Object.entries(other)) sum[name] = (sum[name] ?? 0) + many * times;
  return sum;
};
const dearer = (one: Reads, other: Reads): Reads => (sumOf(one) >= sumOf(other) ? one : other);
export const asText = (tokens: Tokens): string => tokens.join("");
/** How often the body of a loop is run at most. */
function timesOf({ begins, asks, goesOn }: Extract<Statement, { kind: "loop" }>, names: ReadonlyMap<string, string>): number {
  const [named, from] = begins.kind === "does" ? split(begins.tokens, "=") : [], [first, compares, to] = asks, times = Number(names.get(to!) ?? to) - Number(from?.join("")) + Number(compares === "<=");
  if (first !== named?.at(-1) || !/^<=?$/.test(compares ?? "") || asks.length !== 3 || !goesOn.includes("++") || Number.isNaN(times)) throw new Error(`How often is "for (…; ${asText(asks)}; ${asText(goesOn)})" run? Only a loop up to a number can be counted.`);
  return times;
}
/** The most that a dot reads. `never` are conditions that don't hold where it is asked, as they stand in the text without a space. */
export function mostReads({ functions }: Finished, { from = "main", never = [] }: { from?: string; never?: readonly string[] } = {}): Reads {
  // A function never calls itself: one of the same name is another one.
  const inside: Known[] = [];
  const ofTokens = (tokens: Tokens, names: ReadonlyMap<string, string>): Reads => callsIn(tokens).reduce<Reads>((sum, { name, args }) => {
    // What is given is known by its own name in there, and a number by itself.
    const given = args.map((arg) => (arg.length === 1 ? (names.get(arg[0]!) ?? arg[0]!) : (names.get(rootOf(arg)) ?? rootOf(arg))));
    if (READS.test(name)) return added(sum, { [given[0]!]: 1 });
    return added(sum, (functions.get(name) ?? []).filter((one) => one.params.length === args.length && !inside.includes(one)).map((one) => {
      inside.push(one);
      const reads = ofStatement(one.body, new Map(one.params.map(({ name: param }, i) => [param, given[i]!])));
      inside.pop();
      return reads;
    }).reduce(dearer, {}));
  }, {});
  const ofStatement = (statement: Statement, names: ReadonlyMap<string, string>): Reads => {
    switch (statement.kind) {
      case "block": return statement.body.reduce<Reads>((sum, one) => added(sum, ofStatement(one, names)), {});
      case "if": {
        const other = statement.other ? ofStatement(statement.other, names) : {};
        return added(ofTokens(statement.asks, names), never.includes(asText(statement.asks)) ? other : dearer(ofStatement(statement.then, names), other));
      }
      case "loop": return added(ofStatement(statement.begins, names), added(ofStatement(statement.body, names), ofTokens(statement.asks, names)), timesOf(statement, names));
      case "leaves": return {};
      case "does": return ofTokens(statement.tokens, names);
    }
  };
  return functions.get(from)!.map(({ body }) => ofStatement(body, new Map())).reduce(dearer, {});
}

// ---- What compares a dot with those beside it ----

const COMPARES = /^(?:dFdx|dFdy|fwidth|texture|texture2D|textureCube|textureProj)$/;
/** Every place where that is done and the dot beside it may be somewhere else in the text: `where: what if this`. */
export function comparedApart({ functions, varying, globals }: Finished): string[] {
  const all = [...functions.values()].flat(), found = new Set<string>();
  /** Names that differ from dot to dot, for each function, and those functions that give back something that does. */
  const differs = new Map(all.map((one) => [one, new Set<string>()])), givesOther = new Set<string>(), others = new Set(varying);
  const isOther = (tokens: Tokens, known: Known): boolean => tokens.some((token, i) => tokens[i - 1] !== "." && (differs.get(known)!.has(token) || others.has(token) || (tokens[i + 1] === "(" && (READS.test(token) || COMPARES.test(token) || givesOther.has(token)))));
  let isNew = true;
  const mark = (known: Known, name: string) => {
    const set = globals.has(name) ? others : differs.get(known)!;
    if (name === "" || set.has(name)) return;
    set.add(name);
    isNew = true;
  };
  const learn = (statement: Statement, known: Known, isApart: boolean): void => {
    if (statement.kind === "block") for (const one of statement.body) learn(one, known, isApart);
    else if (statement.kind === "if") {
      const apart = isApart || isOther(statement.asks, known);
      learn(statement.then, known, apart);
      if (statement.other) learn(statement.other, known, apart);
    } else if (statement.kind === "loop") {
      learn(statement.begins, known, isApart);
      learn(statement.body, known, isApart);
    } else if (statement.kind === "does") {
      const { tokens, returns } = statement;
      if (returns && !givesOther.has(known.name) && (isApart || isOther(tokens, known))) {
        givesOther.add(known.name);
        isNew = true;
      }
      for (const part of split(tokens, ",")) {
        const sign = part.findIndex((token) => /^(?:[-+*/%&|^]|<<|>>)?=$/.test(token));
        if (sign < 0 || !(isApart || isOther(part.slice(sign + 1), known))) continue;
        const to = part.slice(0, sign).filter((token) => !QUALIFIER.test(token));
        mark(known, (NAME.test(to[1] ?? "") ? to[1] : to[0]) ?? "");
      }
      for (const { name, args } of callsIn(tokens)) for (const callee of functions.get(name) ?? []) if (callee.params.length === args.length) for (const [i, { name: param, isOut }] of callee.params.entries()) {
        if (isApart || isOther(args[i]!, known)) mark(callee, param);
        if (isOut && differs.get(callee)!.has(param)) mark(known, rootOf(args[i]));
      }
    }
  };
  while (isNew) {
    isNew = false;
    for (const known of all) learn(known.body, known, false);
  }
  const compares = new Set<string>();
  for (let size = -1; size !== compares.size;) {
    size = compares.size;
    const does = (statement: Statement): boolean => statement.kind === "block" ? statement.body.some(does) : statement.kind === "if" ? [...callsIn(statement.asks)].some(isOne) || does(statement.then) || (statement.other !== null && does(statement.other)) : statement.kind === "loop" ? does(statement.begins) || does(statement.body) : statement.kind === "does" && callsIn(statement.tokens).some(isOne);
    const isOne = ({ name }: Call): boolean => COMPARES.test(name) || compares.has(name);
    for (const { name, body } of all) if (does(body)) compares.add(name);
  }
  /** Gives back what has been asked by the time that it is over, for whatever comes after it, and whether somebody has left a loop. */
  const look = (statement: Statement, known: Known, asked: readonly string[]): readonly string[] => {
    const tell = (tokens: Tokens) => {
      for (const { name, args, after } of callsIn(tokens)) {
        const why = [...asked, ...after.filter((one) => isOther(one, known)).map(asText)];
        if (why.length > 0 && (COMPARES.test(name) || compares.has(name))) found.add(`${known.name}: ${COMPARES.test(name) ? `${name}(${/^[df]/i.test(name) && !name.startsWith("texture") ? asText(args[0]!) : rootOf(args[0])})` : name} if ${why.at(-1)}`);
      }
    };
    switch (statement.kind) {
      case "block": {
        let now = asked;
        for (const one of statement.body) now = look(one, known, now);
        return now;
      }
      case "if": {
        tell(statement.asks);
        const why = isOther(statement.asks, known) ? [...asked, asText(statement.asks)] : asked;
        look(statement.then, known, why);
        if (statement.other) look(statement.other, known, why.length > asked.length ? [...asked, `not ${why.at(-1)}`] : asked);
        return why.length > asked.length && [statement.then, statement.other].some((one) => one && leaves(one)) ? [...asked, `after ${why.at(-1)}`] : asked;
      }
      case "loop":
        look(statement.begins, known, asked);
        tell(statement.asks);
        // Whoever has left it earlier isn't there the next time round, so it is gone through once more with that.
        look(statement.body, known, breaks(statement.body, known) ? [...asked, "somebody has left the loop"] : asked);
        return asked;
      case "does": tell(statement.tokens);
    }
    return asked;
  };
  /** A dot that is given up is worked out to its end for the sake of its neighbours. */
  const leaves = (statement: Statement): boolean => statement.kind === "block" ? statement.body.some(leaves) : statement.kind === "leaves" ? statement.word !== "discard" : statement.kind === "does" && statement.returns;
  const breaks = (statement: Statement, known: Known, isApart = false): boolean => statement.kind === "block" ? statement.body.some((one) => breaks(one, known, isApart)) : statement.kind === "if" ? [statement.then, statement.other].some((one) => one && breaks(one, known, isApart || isOther(statement.asks, known))) : statement.kind === "leaves" && statement.word === "break" && isApart;
  for (const known of all) look(known.body, known, []);
  return [...found].sort();
}
