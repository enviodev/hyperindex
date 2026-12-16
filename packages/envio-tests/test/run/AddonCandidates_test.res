open Vitest

// yarn 1 and pnpm before 10.29.1 install both linux-x64 binaries, since the
// registry's install metadata leaves out their `libc` field: on a musl host,
// the glibc binary loaded first fails to dlopen and stops envio.
describe("Core.addonCandidates", () => {
  it("tries the binary of the host's libc first on linux-x64", t => {
    t.expect((
      Core.addonCandidates(~platform="linux", ~arch="x64", ~glibc=false),
      Core.addonCandidates(~platform="linux", ~arch="x64", ~glibc=true),
      Core.addonCandidates(~platform="darwin", ~arch="arm64", ~glibc=false),
      Core.addonCandidates(~platform="win32", ~arch="x64", ~glibc=false),
    )).toEqual((
      ["envio-linux-x64-musl", "envio-linux-x64"],
      ["envio-linux-x64", "envio-linux-x64-musl"],
      ["envio-darwin-arm64"],
      [],
    ))
  })
})
