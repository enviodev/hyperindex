// What tests read of the settings the environment gives a run, as Rust reads
// them: `testing.environment`.
type t = {
  logger: Config.loggerSettings,
  chainMetadataIntervalMillis: int,
  pgPort: int,
  envioApiToken?: string,
}

let read = (): t => Core.Testing.environment()->(Utils.magic: JSON.t => t)
