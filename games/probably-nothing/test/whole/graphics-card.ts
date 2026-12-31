/** What the page has under `wholeGraphics`. */
export interface WholeGraphics {
  /** What the graphics card has refused since somebody asked last: programs that don't link, with whatever it says about them, and errors. Whatever is drawn with those isn't there, and nothing else says so in a published page. */
  refused(): string[];
  /** Programs that it has taken. */
  readonly linked: number;
}
declare global {
  interface Window {
    wholeGraphics: WholeGraphics;
  }
}

/** Runs in the page before anything of its own, and is sent there as text: it can use nothing from outside itself. */
export function watchTheGraphicsCard(): void {
  type Context = WebGL2RenderingContext;
  const contexts = new Set<Context>();
  const waiting = new Map<WebGLProgram, Context>();
  const refused: string[] = [];
  const ERRORS: Record<number, string> = { 0x0500: "INVALID_ENUM", 0x0501: "INVALID_VALUE", 0x0502: "INVALID_OPERATION", 0x0505: "OUT_OF_MEMORY", 0x0506: "INVALID_FRAMEBUFFER_OPERATION" };
  let linked = 0;
  /** Three names each shader in its text. */
  const nameOf = (text: string) => /#define SHADER_NAME (.+)/.exec(text)?.[1]?.trim();
  const look = (context: Context, program: WebGLProgram) => {
    waiting.delete(program);
    if (context.isContextLost()) return;
    if (context.getProgramParameter(program, context.LINK_STATUS)) return void linked++;
    const shaders = context.getAttachedShaders(program) ?? [];
    const said = [context.getProgramInfoLog(program), ...shaders.map((shader) => context.getShaderInfoLog(shader))].map((words) => words?.replaceAll("\0", "").trim()).filter(Boolean);
    const name = shaders.map((shader) => nameOf(context.getShaderSource(shader) ?? "")).find(Boolean);
    refused.push(`The graphics card doesn't take the shader ${name ? `"${name}"` : "without a name"}, and nothing that has it is drawn: ${said.join(" ").replace(/\s+/g, " ").slice(0, 400)}`);
  };
  for (const { prototype } of [WebGLRenderingContext, WebGL2RenderingContext] as unknown as { prototype: Context }[]) {
    const { linkProgram, deleteProgram } = prototype;
    prototype.linkProgram = function (program) {
      linkProgram.call(this, program);
      contexts.add(this);
      waiting.set(program, this);
    };
    // Nobody can ask about it any more after this.
    prototype.deleteProgram = function (program) {
      if (program && waiting.has(program)) look(this, program);
      deleteProgram.call(this, program);
    };
  }
  window.wholeGraphics = {
    refused() {
      for (const [program, context] of [...waiting]) look(context, program);
      for (const context of contexts) {
        // One that is gone says only that, and the game has its own words for it.
        for (let error = context.getError(); error !== context.NO_ERROR && !context.isContextLost(); error = context.getError()) refused.push(`The graphics card says ${ERRORS[error] ?? error}.`);
      }
      return refused.splice(0);
    },
    get linked() {
      return linked;
    },
  };
}
