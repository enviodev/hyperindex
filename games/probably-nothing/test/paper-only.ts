import { vi } from "vitest";

/** Enough of a page for whatever draws its own paper and paint, where nobody looks at the drawings. */
export function paperOnly(): void {
  const nothing: unknown = new Proxy(() => nothing, { get: (_, name) => (name === Symbol.toPrimitive ? () => 1 : name === "then" ? undefined : nothing), set: () => true });
  const canvas = () => ({ width: 1, height: 1, style: {}, getContext: () => nothing });
  vi.stubGlobal("document", { fonts: { load: () => Promise.resolve([]) }, createElement: canvas });
}
