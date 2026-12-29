open Vitest

// Test files run beside each other, so two that serve on the same port get each other's requests.
let filesByPort: unit => dict<array<string>> = %raw(`() => {
  const byPort = {};
  for (const file of globSync("test/**/*_test.res")) {
    for (const [port] of readFileSync(file, "utf8").matchAll(/\b18\d{3}\b/g)) {
      const files = (byPort[port] ??= []);
      if (!files.includes(file)) files.push(file);
    }
  }
  return byPort;
}`)
%%raw(`import { globSync, readFileSync } from "node:fs"`)

describe("The port a test serves on", () => {
  it("is in no other test file", t => {
    let shared =
      filesByPort()
      ->Dict.toArray
      ->Array.filter(((_, files)) => files->Array.length > 1)
    t.expect(shared).toEqual([])
  })
})
