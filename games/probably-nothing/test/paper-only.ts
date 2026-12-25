import { vi } from "vitest";

/** Enough of a page for whatever draws its own paper and paint, where nobody looks at the drawings. */
export function paperOnly(): void {
  const nothing: unknown = new Proxy(() => nothing, { get: (_, name) => (name === Symbol.toPrimitive ? () => 1 : name === "then" ? undefined : nothing), set: () => true });
  const element = () => ({ width: 1, height: 1, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, getContext: () => nothing, setAttribute() {}, append() {}, replaceChildren() {}, addEventListener() {}, remove() {} });
  vi.stubGlobal("document", { fonts: { load: () => Promise.resolve([]) }, body: element(), createElement: element, querySelector: () => null });
}
