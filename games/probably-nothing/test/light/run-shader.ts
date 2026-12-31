/**
 * Runs the text of a shader for one dot, here, without a graphics card: what a test says about light is then said by the shader that the game draws with,
 * and never by a copy of it that somebody forgot to change. It knows as much of GLSL as the shaders of the game and of three use. Numbers are
 * more exact than on a card. What differs from one dot to the next (`fwidth`) is nothing, as in the middle of something large.
 */
export type Value = number | boolean | string | readonly Value[] | Picture | { readonly [field: string]: Value };
/** What a shader reads a texture through. */
export abstract class Picture {
  abstract readonly size: readonly number[];
  /** One texel of it. */
  abstract fetch(at: readonly number[]): number | readonly number[];
  /** Anywhere on it, 0 to 1 along each side. */
  abstract sample(at: readonly number[], detail?: number): number | readonly number[];
}
/** The same everywhere. */
export class PlainPicture extends Picture {
  readonly size = [1024, 1024, 1024];
  private readonly color: number | readonly number[];
  constructor(...color: number[]) {
    super();
    this.color = color.length === 1 ? color[0]! : color;
  }
  fetch(): number | readonly number[] {
    return this.color;
  }
  sample(): number | readonly number[] {
    return this.color;
  }
}
/** Uniforms, varyings and what the card itself says of a dot, by the names in the shader. */
export type Given = Readonly<Record<string, Value>>;
export interface Shader {
  /** What it writes, by the names in the shader. Null: it leaves the dot alone. */
  run(given: Given): Record<string, Value> | null;
  /** One of its functions by itself. */
  call(name: string, args: readonly Value[], given?: Given): Value;
}

// ---- What is worked out while it runs ----

type Loose = any;
const isMatrix = (value: Loose): boolean => Array.isArray(value) && Array.isArray(value[0]);
const copy = (value: Loose): Loose => (Array.isArray(value) ? value.map(copy) : value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype ? Object.fromEntries(Object.entries(value).map(([name, field]) => [name, copy(field)])) : value);
const each = (work: (...values: number[]) => number | boolean) => (...values: Loose[]): Loose => {
  const long = values.find(Array.isArray) as Loose[] | undefined;
  return long ? long.map((_, i) => each(work)(...values.map((value) => (Array.isArray(value) ? value[i] : value)))) : work(...values);
};
const dot = (a: Loose, b: Loose): number => (Array.isArray(a) ? a.reduce((sum: number, value: number, i: number) => sum + value * b[i], 0) : a * b);
const times = each((a, b) => a * b), plus = each((a, b) => a + b), minus = each((a, b) => a - b);
function multiplied(a: Loose, b: Loose): Loose {
  if (typeof a === "number" && typeof b === "number") return a * b;
  if (isMatrix(a) && isMatrix(b)) return b.map((column: Loose) => multiplied(a, column));
  if (isMatrix(a) && Array.isArray(b)) return a[0].map((_: number, row: number) => b.reduce((sum, value, i) => sum + a[i][row] * value, 0));
  if (Array.isArray(a) && isMatrix(b)) return b.map((column: Loose) => dot(a, column));
  return times(a, b);
}
const SWIZZLES = ["xyzw", "rgba", "stpq"];
const placeOf = (letter: string): number => Math.max(...SWIZZLES.map((set) => set.indexOf(letter)));
function get(value: Loose, name: string): Loose {
  if (!Array.isArray(value)) return value[name];
  return name.length === 1 ? value[placeOf(name)] : [...name].map((letter) => value[placeOf(letter)]);
}
function put(value: Loose, name: string, to: Loose): Loose {
  if (!Array.isArray(value)) value[name] = to;
  else if (name.length === 1) value[placeOf(name)] = to;
  else [...name].forEach((letter, i) => (value[placeOf(letter)] = to[i]));
  return to;
}
const SCALARS: Record<string, (value: Loose) => Loose> = { float: Number, int: (value) => Math.trunc(Number(value)), uint: (value) => Math.trunc(Number(value)), bool: Boolean };
function make(type: string, args: Loose[]): Loose {
  const scalar = SCALARS[type];
  const flat = args.flat(2);
  if (scalar) return scalar(flat[0]);
  const size = Number(type.at(-1));
  if (!type.startsWith("mat")) {
    const part = SCALARS[type.startsWith("i") || type.startsWith("u") ? "int" : type.startsWith("b") ? "bool" : "float"]!;
    return Array.from({ length: size }, (_, i) => part(flat[flat.length === 1 ? 0 : i]));
  }
  if (isMatrix(args[0])) return Array.from({ length: size }, (_, x) => Array.from({ length: size }, (_, y) => args[0][x]?.[y] ?? Number(x === y)));
  return Array.from({ length: size }, (_, x) => Array.from({ length: size }, (_, y) => (flat.length === 1 ? (x === y ? flat[0] : 0) : flat[x * size + y])));
}
/** Whether a value can be given for a parameter of this type. */
function fits(value: Loose, type: string): boolean {
  if (/^(float|int|uint)$/.test(type)) return typeof value === "number";
  if (type === "bool") return typeof value === "boolean";
  if (/^[iub]?vec/.test(type)) return Array.isArray(value) && !isMatrix(value) && value.length === Number(type.at(-1));
  return !type.startsWith("mat") || (isMatrix(value) && value.length === Number(type.at(-1)));
}
const smooth = (from: number, to: number, x: number): number => {
  const t = from === to ? Number(x >= to) : Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const scaled = (value: Loose, by: number): Loose => (Array.isArray(value) ? value.map((part) => part * by) : value * by);
const still = (value: Loose): Loose => (Array.isArray(value) ? value.map(() => 0) : 0);
let reads = 0;
/** How often somebody has read a texture since the last time that this was asked. */
export function readsSince(): number {
  const since = reads;
  reads = 0;
  return since;
}
const read = (from: Picture, at: Loose, detail?: number): Loose => {
  reads++;
  return from.sample(at, detail);
};
const KNOWN: Record<string, (...values: Loose[]) => Loose> = {
  radians: each((x) => (x * Math.PI) / 180), degrees: each((x) => (x * 180) / Math.PI),
  sin: each(Math.sin), cos: each(Math.cos), tan: each(Math.tan), asin: each(Math.asin), acos: each(Math.acos), tanh: each(Math.tanh),
  atan: each((y, x) => (x === undefined ? Math.atan(y) : Math.atan2(y, x))),
  pow: each((x, y) => x ** y), exp: each(Math.exp), exp2: each((x) => 2 ** x), log: each(Math.log), log2: each(Math.log2), sqrt: each(Math.sqrt), inversesqrt: each((x) => 1 / Math.sqrt(x)),
  abs: each(Math.abs), sign: each(Math.sign), floor: each(Math.floor), ceil: each(Math.ceil), round: each(Math.round), trunc: each(Math.trunc), fract: each((x) => x - Math.floor(x)), mod: each((x, y) => x - y * Math.floor(x / y)),
  min: each(Math.min), max: each(Math.max), clamp: each((x, low, high) => Math.min(high, Math.max(low, x))), mix: each((a, b, t) => (typeof t === "boolean" ? (t ? b : a) : a * (1 - t) + b * t)), step: each((edge, x) => Number(x >= edge)), smoothstep: each(smooth),
  isnan: each(Number.isNaN), isinf: each((x) => Math.abs(x) === Infinity),
  dot, length: (a) => Math.sqrt(dot(a, a)), distance: (a, b) => KNOWN["length"]!(minus(a, b)), normalize: (a) => scaled(a, 1 / Math.sqrt(dot(a, a))),
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  reflect: (way, normal) => minus(way, scaled(normal, 2 * dot(normal, way))),
  faceforward: (normal, way, by) => (dot(by, way) < 0 ? normal : scaled(normal, -1)),
  transpose: (a: number[][]) => a[0]!.map((_, row) => a.map((column) => column[row])),
  lessThan: each((a, b) => a < b), lessThanEqual: each((a, b) => a <= b), greaterThan: each((a, b) => a > b), greaterThanEqual: each((a, b) => a >= b), equal: each((a, b) => a === b), notEqual: each((a, b) => a !== b), not: each((a) => !a),
  any: (a: boolean[]) => a.some(Boolean), all: (a: boolean[]) => a.every(Boolean),
  dFdx: still, dFdy: still, fwidth: still,
  texture: read, texture2D: read, textureLod: read, texelFetch: (from: Picture, at) => {
    reads++;
    return from.fetch(at);
  }, textureSize: (from: Picture) => [...from.size],
};
const LEFT_OUT = Symbol("discard");
const RUNTIME = {
  copy, get, put, make, fits, known: KNOWN, plus, minus, multiplied, LEFT_OUT,
  divided: each((a, b) => a / b), dividedWhole: each((a, b) => Math.trunc(a / b)), negative: each((a) => -a),
  same: (a: Loose, b: Loose): boolean => JSON.stringify(a) === JSON.stringify(b),
  field(given: Given, name: string): Value {
    const value = given[name];
    if (value === undefined) throw new Error(`The shader reads "${name}", and nobody has said what that is.`);
    return value;
  },
};

// ---- Before it is read: `#define` and `#if` ----

type Macro = { params: string[] | null; body: string };
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "").replace(/\\\n/g, " ");
function expand(text: string, macros: Map<string, Macro>, inside: readonly string[] = []): string {
  let out = "";
  const word = /[A-Za-z_]\w*|\d[\w.]*/g;
  let done = 0;
  for (let found = word.exec(text); found; found = word.exec(text)) {
    const [name] = found, macro = macros.get(name);
    if (!macro || inside.includes(name)) continue;
    let end = word.lastIndex;
    let body = macro.body;
    if (macro.params) {
      const open = /^\s*\(/.exec(text.slice(end));
      if (!open) continue;
      const args = [""];
      let depth = 1;
      for (end += open[0].length; depth > 0; end++) {
        const letter = text[end];
        if (letter === undefined) throw new Error(`"${name}(" is never closed.`);
        depth += letter === "(" ? 1 : letter === ")" ? -1 : 0;
        if (letter === "," && depth === 1) args.push("");
        else if (depth > 0) args[args.length - 1] += letter;
      }
      const values = args.map((arg) => expand(arg.trim(), macros, inside));
      body = body.replace(/[A-Za-z_]\w*/g, (one) => values[macro.params!.indexOf(one)] ?? one);
    }
    out += text.slice(done, found.index) + expand(body, macros, [...inside, name]);
    done = word.lastIndex = end;
  }
  return out + text.slice(done);
}
function holds(condition: string, macros: Map<string, Macro>): boolean {
  const known = condition.replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (_, one: string, other: string) => String(Number(macros.has(one ?? other))));
  const plain = expand(known, macros).replace(/[A-Za-z_]\w*/g, "0");
  if (!/^[\d\s.()<>=!&|+*/-]*$/.test(plain)) throw new Error(`"#if ${condition}" is more than can be worked out here.`);
  return Boolean(new Function(`return ${plain};`)());
}
/** Every `#define` and `#if` is done. */
export function preprocessed(source: string, defines: Readonly<Record<string, string | number>>): string {
  const macros = new Map<string, Macro>(Object.entries(defines).map(([name, value]) => [name, { params: null, body: String(value) }]));
  const ifs: { isOn: boolean; wasOn: boolean }[] = [];
  const isOn = () => ifs.every((one) => one.isOn);
  let [out, waiting] = ["", ""];
  const flush = () => {
    out += expand(waiting, macros);
    waiting = "";
  };
  for (const line of withoutComments(source).split("\n")) {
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

// ---- From GLSL to JavaScript ----

interface Expression {
  code: string;
  /** Of whole numbers, which are divided another way. */
  isWhole?: boolean;
  /** How something is written there. */
  assign?: (value: string) => string;
}
interface Parameter {
  type: string;
  name: string;
  isOut: boolean;
}
interface Known {
  js: string;
  params: Parameter[];
  isWhole: boolean;
}
const TYPE = /^(void|bool|int|uint|float|[iub]?vec[234]|mat[234]|[iu]?sampler\w+)$/;
const QUALIFIERS = new Set(["const", "uniform", "varying", "attribute", "in", "out", "inout", "flat", "smooth", "centroid", "highp", "mediump", "lowp", "invariant"]);
const LEVELS = [["||"], ["^^"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
const isWholeType = (type: string): boolean => /^(int|uint|[iu]vec\d)$/.test(type);

class Translator {
  private readonly tokens: string[];
  private at = 0;
  private names = 0;
  private readonly scopes: Map<string, Expression>[] = [new Map()];
  private readonly structs = new Map<string, string[]>();
  readonly functions = new Map<string, Known[]>();
  readonly outs: { name: string; js: string }[] = [];
  /** Run once for each dot, in the order they are written. */
  private readonly begins: string[] = [];
  private readonly globals: string[] = [];
  private outsHere: string[] | null = null;

  constructor(text: string) {
    this.tokens = text.match(/(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|0x[\da-fA-F]+|\d+|[A-Za-z_]\w*|<<=|>>=|\+\+|--|[-+*/%<>=!&|^]=|&&|\|\||\^\^|<<|>>|\S/g) ?? [];
    for (const name of ["gl_FragColor", "gl_FragDepth"]) this.addOut(name);
  }

  translate(): string {
    const functions: string[] = [];
    while (this.at < this.tokens.length) {
      const made = this.outermost();
      if (made) functions.push(made);
    }
    return `"use strict";
const { copy, get, put, make, fits, known, plus, minus, multiplied, divided, dividedWhole, negative, same, field, LEFT_OUT } = R;
let given;
${this.globals.length > 0 ? `let ${this.globals.join(", ")};` : ""}
const begin = (now) => { given = now; ${this.begins.join(" ")} };
${functions.join("\n")}
return { begin, functions: { ${[...this.functions].map(([name, all]) => `${name}: [${all.map(({ js }) => js).join(", ")}]`).join(", ")} }, outs: () => ({ ${this.outs.map(({ name, js }) => `${name}: ${js}`).join(", ")} }) };`;
  }

  // Reading

  private get next(): string {
    return this.tokens[this.at] ?? "";
  }
  private take(): string {
    return this.tokens[this.at++] ?? "";
  }
  private expect(...wanted: string[]): void {
    for (const one of wanted) if (this.next !== one) throw new Error(`"${one}" was to come, and there is "${this.tokens.slice(this.at - 8, this.at + 4).join(" ")}".`);
    else this.at++;
  }
  private skips(one: string): boolean {
    if (this.next !== one) return false;
    this.at++;
    return true;
  }
  private isType(token: string): boolean {
    return TYPE.test(token) || this.structs.has(token);
  }

  // What is known by which name

  private jsName(name: string): string {
    return `${name}_${this.names++}`;
  }
  private declare(name: string, type: string): string {
    const js = this.jsName(name);
    this.scopes.at(-1)!.set(name, { code: js, isWhole: isWholeType(type), assign: (value) => `(${js} = ${value})` });
    return js;
  }
  private addOut(name: string): void {
    const js = this.declare(name, "vec4");
    this.globals.push(js);
    // Whoever writes only some of it has to have something to write into.
    this.begins.push(`${js} = [0, 0, 0, 0];`);
    this.outs.push({ name, js });
  }

  private outermost(): string | null {
    if (this.skips(";")) return null;
    if (this.next === "precision") {
      while (this.take() !== ";");
      return null;
    }
    if (this.skips("layout")) while (this.take() !== ")");
    if (this.skips("struct")) return this.struct();
    const said = this.qualifiers();
    const type = this.take();
    if (!this.isType(type)) throw new Error(`"${type}" is no type that is known here, at "${this.tokens.slice(this.at - 6, this.at + 6).join(" ")}".`);
    if (this.tokens[this.at + 1] === "(") return this.function(type);
    do {
      const name = this.take();
      if (said.has("out")) this.addOut(name);
      else if (said.has("uniform") || said.has("varying") || said.has("in") || said.has("attribute")) this.scopes[0]!.set(name, { code: `field(given, "${name}")`, isWhole: isWholeType(type) });
      else {
        const { js, value } = this.declarator(name, type);
        this.globals.push(js);
        if (value) this.begins.push(`${js} = ${value};`);
      }
      if (this.skips("[")) while (this.take() !== "]");
    } while (this.skips(","));
    this.expect(";");
    return null;
  }
  private qualifiers(): Set<string> {
    const said = new Set<string>();
    while (QUALIFIERS.has(this.next)) said.add(this.take());
    return said;
  }
  private struct(): null {
    const name = this.take(), fields: string[] = [];
    this.expect("{");
    while (!this.skips("}")) {
      this.qualifiers();
      this.take();
      do {
        fields.push(this.take());
        if (this.skips("[")) while (this.take() !== "]");
      } while (this.skips(","));
      this.expect(";");
    }
    this.expect(";");
    this.structs.set(name, fields);
    return null;
  }
  /** After its type and its name. */
  private declarator(name: string, type: string): { js: string; value: string | null } {
    const isList = this.skips("[");
    if (isList) while (this.take() !== "]");
    const value = this.skips("=") ? `copy(${this.assignment().code})` : isList ? "[]" : this.structs.has(type) ? "{}" : /^(?:[iub]?vec|mat)/.test(type) ? `make("${type}", [0])` : null;
    return { js: this.declare(name, type), value };
  }
  private function(type: string): string | null {
    const name = this.take(), params: Parameter[] = [];
    this.scopes.push(new Map());
    this.expect("(");
    while (!this.skips(")")) {
      const said = this.qualifiers();
      const type = this.take();
      if (type !== "void") params.push({ type, name: this.isPlainName(this.next) ? this.declare(this.take(), type) : this.jsName("unnamed"), isOut: said.has("out") || said.has("inout") });
      if (this.skips("[")) while (this.take() !== "]");
      this.skips(",");
    }
    const all = this.functions.get(name) ?? [];
    let own = all.find((other) => other.params.map(({ type }) => type).join() === params.map(({ type }) => type).join());
    if (!own) this.functions.set(name, [...all, (own = { js: this.jsName(name), params, isWhole: isWholeType(type) })]);
    own.params = params;
    if (this.skips(";")) {
      this.scopes.pop();
      return null;
    }
    const outs = params.filter(({ isOut }) => isOut).map(({ name }) => name);
    this.outsHere = outs.length > 0 ? outs : null;
    const body = this.block();
    this.scopes.pop();
    // What is given is a copy, as it is on a card.
    const copies = params.filter(({ type }) => !type.includes("sampler")).map(({ name }) => `${name} = copy(${name});`).join(" ");
    return `function ${own.js}(${params.map(({ name }) => name).join(", ")}) { ${copies} ${body} ${outs.length > 0 ? `return [undefined, ${outs.join(", ")}];` : ""} }`;
  }
  private isPlainName(token: string): boolean {
    return /^[A-Za-z_]\w*$/.test(token);
  }

  // Statements

  private block(): string {
    this.expect("{");
    this.scopes.push(new Map());
    let out = "{ ";
    while (!this.skips("}")) out += `${this.statement()} `;
    this.scopes.pop();
    return `${out}}`;
  }
  private statement(): string {
    if (this.next === "{") return this.block();
    if (this.skips(";")) return ";";
    if (this.skips("if")) {
      this.expect("(");
      const condition = this.expression().code;
      this.expect(")");
      const then = this.statement();
      return `if (${condition}) { ${then} }${this.skips("else") ? ` else { ${this.statement()} }` : ""}`;
    }
    if (this.skips("for")) {
      this.scopes.push(new Map());
      this.expect("(");
      const first = this.statement();
      const condition = this.next === ";" ? "true" : this.expression().code;
      this.expect(";");
      const after = this.next === ")" ? "" : this.expression().code;
      this.expect(")");
      const body = this.statement();
      this.scopes.pop();
      return `{ ${first} for (; ${condition}; ${after}) { ${body} } }`;
    }
    if (this.skips("while")) {
      this.expect("(");
      const condition = this.expression().code;
      this.expect(")");
      return `while (${condition}) { ${this.statement()} }`;
    }
    if (this.skips("return")) {
      const value = this.next === ";" ? "undefined" : this.expression().code;
      this.expect(";");
      return `return ${this.outsHere ? `[${value}, ${this.outsHere.join(", ")}]` : value};`;
    }
    if (this.next === "break" || this.next === "continue") {
      const word = this.take();
      this.expect(";");
      return `${word};`;
    }
    if (this.skips("discard")) {
      this.expect(";");
      return "throw LEFT_OUT;";
    }
    const said = this.qualifiers();
    if (said.size > 0 || (this.isType(this.next) && this.isPlainName(this.tokens[this.at + 1] ?? ""))) {
      const type = this.take(), made: string[] = [];
      do {
        const { js, value } = this.declarator(this.take(), type);
        made.push(value ? `${js} = ${value}` : js);
      } while (this.skips(","));
      this.expect(";");
      return `let ${made.join(", ")};`;
    }
    const { code } = this.expression();
    this.expect(";");
    return `${code};`;
  }

  // Expressions

  private expression(): Expression {
    let one = this.assignment();
    while (this.skips(",")) one = { ...one, code: `(${one.code}, ${this.assignment().code})` };
    return one;
  }
  private assignment(): Expression {
    const to = this.choice();
    const operator = /^([-+*/%&|^]|<<|>>)?=$/.exec(this.next);
    if (!operator) return to;
    if (!to.assign) throw new Error(`Nothing can be written to "${to.code}".`);
    this.at++;
    const value = this.assignment();
    const code = operator[1] ? this.worked(operator[1], to, value).code : `copy(${value.code})`;
    return { code: to.assign(code), isWhole: to.isWhole ?? false };
  }
  private choice(): Expression {
    const condition = this.binary(0);
    if (!this.skips("?")) return condition;
    const then = this.assignment();
    this.expect(":");
    const other = this.assignment();
    return { code: `(${condition.code} ? ${then.code} : ${other.code})`, isWhole: then.isWhole ?? false };
  }
  private binary(level: number): Expression {
    const operators = LEVELS[level];
    if (!operators) return this.unary();
    let left = this.binary(level + 1);
    while (operators.includes(this.next)) left = this.worked(this.take(), left, this.binary(level + 1));
    return left;
  }
  private worked(operator: string, a: Expression, b: Expression): Expression {
    const isWhole = a.isWhole === true && b.isWhole === true;
    const by = { "+": "plus", "-": "minus", "*": "multiplied", "/": isWhole ? "dividedWhole" : "divided" }[operator];
    if (by) return { code: `${by}(${a.code}, ${b.code})`, isWhole };
    if (operator === "==" || operator === "!=") return { code: `${operator === "!=" ? "!" : ""}same(${a.code}, ${b.code})` };
    return { code: `(${a.code} ${operator === "^^" ? "!==" : operator} ${b.code})`, isWhole };
  }
  private unary(): Expression {
    if (this.skips("-")) {
      const of = this.unary();
      return { code: `negative(${of.code})`, isWhole: of.isWhole ?? false };
    }
    if (this.skips("+")) return this.unary();
    if (this.skips("!")) return { code: `!${this.unary().code}` };
    if (this.next === "++" || this.next === "--") {
      const by = this.take()[0], of = this.unary();
      return { code: of.assign!(`${of.code} ${by} 1`), isWhole: of.isWhole ?? false };
    }
    return this.postfix(this.primary());
  }
  private postfix(of: Expression): Expression {
    for (;;) {
      if (this.skips(".")) {
        const name = this.take(), { code, isWhole = false } = of;
        if (name === "length" && this.skips("(")) {
          this.expect(")");
          of = { code: `${code}.length`, isWhole: true };
        } else of = { code: `get(${code}, "${name}")`, isWhole, assign: (value) => `put(${code}, "${name}", ${value})` };
      } else if (this.skips("[")) {
        const { code, isWhole = false } = of, place = this.expression().code;
        this.expect("]");
        of = { code: `${code}[${place}]`, isWhole, assign: (value) => `(${code}[${place}] = ${value})` };
      } else if (this.next === "++" || this.next === "--") {
        const by = this.take()[0]!, { code, assign, isWhole = false } = of;
        // It is what it was before.
        of = { code: `(${assign!(`${code} ${by} 1`)} ${by === "+" ? "-" : "+"} 1)`, isWhole };
      } else return of;
    }
  }
  private primary(): Expression {
    const token = this.take();
    if (token === "(") {
      const { code, isWhole = false } = this.expression();
      this.expect(")");
      return { code: `(${code})`, isWhole };
    }
    if (/^[\d.]/.test(token)) {
      const isWhole = /^\d+$|^0x/.test(token);
      if (isWhole) this.skips("u");
      else this.skips("f");
      return { code: token.replace(/^0+(?=\d)/, ""), isWhole };
    }
    if (token === "true" || token === "false") return { code: token };
    if (this.isType(token) && this.next === "[") {
      while (this.take() !== "]");
      return { code: `[${this.args().map(({ code }) => `copy(${code})`).join(", ")}]`, isWhole: isWholeType(token) };
    }
    if (this.next === "(") return this.called(token);
    for (const scope of [...this.scopes].reverse()) {
      const found = scope.get(token);
      if (found) return found;
    }
    // Those that come from the card, and what three puts before every shader.
    return { code: `field(given, "${token}")` };
  }
  private args(): Expression[] {
    const args: Expression[] = [];
    this.expect("(");
    while (!this.skips(")")) {
      args.push(this.assignment());
      this.skips(",");
    }
    return args;
  }
  private called(name: string): Expression {
    const args = this.args(), codes = args.map(({ code }) => code);
    const fields = this.structs.get(name);
    if (fields) return { code: `{ ${fields.map((field, i) => `${field}: copy(${codes[i]})`).join(", ")} }`.replace(/^(.*)$/s, "($1)") };
    if (TYPE.test(name)) return { code: `make("${name}", [${codes.join(", ")}])`, isWhole: isWholeType(name) };
    const candidates = this.functions.get(name)?.filter(({ params }) => params.length === args.length) ?? [];
    const [first, ...others] = candidates;
    if (!first) {
      if (!Object.hasOwn(KNOWN, name)) throw new Error(`Nobody here knows the function "${name}".`);
      return { code: `known.${name}(${codes.join(", ")})`, isWhole: name === "textureSize" || (/^(min|max|abs|clamp)$/.test(name) && args.every(({ isWhole }) => isWhole)) };
    }
    const outs = first.params.flatMap(({ isOut }, i) => (isOut ? [i] : []));
    if (others.length > 0) {
      const values = this.jsName("args");
      this.globals.push(values);
      const pick = candidates.reduceRight((rest, { js, params }) => `${params.map(({ type }, i) => `fits(${values}[${i}], "${type}")`).join(" && ")} ? ${js}(...${values}) : ${rest}`, "undefined");
      return { code: `(${values} = [${codes.join(", ")}], ${pick})`, isWhole: first.isWhole };
    }
    const call = `${first.js}(${codes.join(", ")})`;
    if (outs.length === 0) return { code: call, isWhole: first.isWhole };
    const back = this.jsName("back");
    this.globals.push(back);
    return { code: `(${back} = ${call}, ${outs.map((of, i) => args[of]!.assign!(`${back}[${i + 1}]`)).join(", ")}, ${back}[0])`, isWhole: first.isWhole };
  }
}

/** Reads a fragment shader once, for as many dots as somebody asks about. */
export function readShader(text: string, defines: Readonly<Record<string, string | number>> = {}): Shader {
  const translator = new Translator(preprocessed(text, defines));
  const code = translator.translate();
  const { begin, functions, outs } = new Function("R", code)(RUNTIME) as { begin: (given: Given) => void; functions: Record<string, ((...args: Loose[]) => Loose)[]>; outs: () => Record<string, Value> };
  return {
    run(given) {
      begin(given);
      try {
        functions["main"]![0]!();
      } catch (error) {
        if (error === LEFT_OUT) return null;
        throw error;
      }
      return copy(outs());
    },
    call(name, args, given = {}) {
      begin(given);
      const all = translator.functions.get(name) ?? [];
      const fitting = all.findIndex(({ params }) => params.length === args.length && params.every(({ type }, i) => fits(args[i], type)));
      if (fitting < 0) throw new Error(`The shader has no function "${name}" for ${JSON.stringify(args)}.`);
      return functions[name]![fitting]!(...args);
    },
  };
}
