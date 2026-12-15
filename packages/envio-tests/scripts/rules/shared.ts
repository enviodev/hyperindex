// Paths are repo-relative with forward slashes, so they mean the same thing
// whether the lint runs from the package, from the root, or from CI, and so
// GitHub can attach an annotation to the line.
export type file = { path: string; text: string };

export type violation = { file: string; line: number; title: string; fix: string };

export const testRoot = "packages/envio-tests/test/";
export const runtimeRoot = "packages/envio/src/";

export const isRescript = ({ path }: file) => path.endsWith(".res");

export const testRescriptFiles = (files: file[]) =>
  files.filter((file) => file.path.startsWith(testRoot) && isRescript(file));

export const isTestHelper = (path: string) => path.startsWith(`${testRoot}helpers/`);

// The scaffolds under the CLI's templates are user projects: they have no
// `Utils` of ours to cast with, and a Handlebars file is not ReScript yet.
export const rescriptFilesOutsideTemplates = (files: file[]) =>
  files.filter((file) => isRescript(file) && !file.path.startsWith("packages/cli/templates/"));

// Every rule asks for the same files, so each is scanned once.
const blankedCommentsOnly = new Map<string, string>();
const blankedWithStrings = new Map<string, string>();

// ReScript source with its comments blanked, and its string contents too when
// asked. Blanked, not cut, so a line or an offset in the result is the same
// one in the file. It reads strings to know that a `//` or a `/*` inside one
// opens no comment, and comments nest. Code inside a template's `${...}` stays
// code.
export const blankComments = (text: string, { andStrings = false } = {}) => {
  const blanked = andStrings ? blankedWithStrings : blankedCommentsOnly;
  const known = blanked.get(text);
  if (known !== undefined) return known;
  const result = text.split("");
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at++) if (result[at] !== "\n") result[at] = " ";
  };
  let at = 0;
  const skipString = () => {
    const start = at++;
    while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
    if (andStrings) blank(start + 1, at);
    at++;
  };
  const skipTemplate = () => {
    let literalStart = ++at;
    while (at < text.length && text[at] !== "`") {
      if (text[at] === "\\") {
        at += 2;
      } else if (text[at] === "$" && text[at + 1] === "{") {
        if (andStrings) blank(literalStart, at);
        at += 2;
        skipCode(true);
        literalStart = at;
      } else {
        at++;
      }
    }
    if (andStrings) blank(literalStart, at);
    at++;
  };
  const skipCode = (untilClosingBrace: boolean) => {
    let braces = 0;
    while (at < text.length) {
      const char = text[at];
      const next = text[at + 1];
      if (char === "/" && next === "/") {
        const end = text.indexOf("\n", at);
        blank(at, end === -1 ? text.length : end);
        at = end === -1 ? text.length : end;
      } else if (char === "/" && next === "*") {
        const start = at;
        let depth = 0;
        do {
          if (text.startsWith("/*", at)) depth++;
          else if (text.startsWith("*/", at)) depth--;
          at += text.startsWith("/*", at) || text.startsWith("*/", at) ? 2 : 1;
        } while (depth > 0 && at < text.length);
        blank(start, at);
      } else if (char === '"') {
        skipString();
      } else if (char === "`") {
        skipTemplate();
      } else if (char === "'" && /^'(?:\\.|[^\\'])'/.test(text.slice(at, at + 4))) {
        // A char literal, so `'"'` opens no string.
        at += text[at + 1] === "\\" ? 4 : 3;
      } else if (untilClosingBrace && char === "}" && braces === 0) {
        at++;
        return;
      } else {
        if (char === "{") braces++;
        if (char === "}") braces--;
        at++;
      }
    }
  };
  skipCode(false);
  const joined = result.join("");
  blanked.set(text, joined);
  return joined;
};

export const lineAtOffset = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

// Work off the source clock (a handler or effect taking time, events from the
// addon's threads, throttled writes) still takes real time, and says so: a
// `// Real time:` comment covers the statement it sits on or above, the lines
// below it indented at least as deep, up to the next blank line.
const indentOf = (line: string) => line.length - line.trimStart().length;
export const isRealTimeAt = (lines: string[], index: number) => {
  for (let at = index; at >= 0 && lines[at].trim() !== ""; at--) {
    if (/\/\/\s*Real time:/.test(lines[at])) {
      const indent = indentOf(lines[at]);
      return lines.slice(at + 1, index + 1).every((line) => indentOf(line) >= indent);
    }
  }
  return false;
};

// The opening lines of the blocks around `index`, innermost first, read from
// code with its comments blanked. A header over several lines, such as a
// `while (` whose condition wraps, is given by its first line.
const enclosingHeaders = (code: string[], index: number) => {
  const headers: string[] = [];
  let indent = indentOf(code[index]);
  for (let at = index - 1; at >= 0 && indent > 0; at--) {
    if (code[at].trim() === "" || indentOf(code[at]) >= indent) continue;
    indent = indentOf(code[at]);
    let start = at;
    while (/^\s*[)\]}]/.test(code[start]) && start > 0) {
      start--;
      while (start > 0 && (code[start].trim() === "" || indentOf(code[start]) > indent)) start--;
    }
    headers.push(code[start]);
    at = start;
  }
  return headers;
};

// A wait inside a loop that checks for what it waits on is a poll, which ends
// when the thing arrives, however slow the machine. A loop that runs until a
// span of real time has passed (`while Date.now() -. since < ...`) checks for
// nothing: it is a fixed wait. So is a `for` loop that waits on every pass: it
// counts as a poll only where an `if` inside it guards the wait.
export const isInPoll = (code: string[], index: number) => {
  const headers = [code[index], ...enclosingHeaders(code, index)];
  return headers.some(
    (header, depth) =>
      /\blet rec\b/.test(header) ||
      (/\bwhile\b/.test(header) && !/\bwhile\s*\(?\s*Date\.now\(\)\s*-/.test(header)) ||
      (/\bfor\b/.test(header) && headers.slice(1, depth).some((inner) => /^\s*(?:\}\s*else\s+)?if\b/.test(inner))),
  );
};

// A real wait: a zero delay is a turn of the event loop, not time.
export const realDelay = /\bUtils\.delay\((?!0\))([^)]*)\)/;

const handlerStart = /\b(?:preloadHandler|handler|contractRegister)\s*:\s*async\b/;

export const isInHandler = (code: string[], index: number) =>
  [code[index], ...enclosingHeaders(code, index)].some((header) => handlerStart.test(header));
