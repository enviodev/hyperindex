// What tests read of the settings the environment gives a run, as Rust reads
// them: `testing.environment`.
type loggerSettings = {
  strategy: string,
  file: string,
  level?: Logger.level,
  fileLevel: Logger.level,
}

type t = {
  logger: loggerSettings,
  chainMetadataIntervalMillis: int,
  pgPort: int,
  envioApiToken?: string,
}

let read = (): t => Core.Testing.environment()->(Utils.magic: JSON.t => t)
