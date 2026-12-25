use crate::constants::project_paths::DEFAULT_CONFIG_PATH;

use clap::{Args, Parser, Subcommand};
use clap_markdown::MarkdownOptions;
use strum::{Display, EnumIter, EnumString};
use subenum::subenum;

use super::init_config::{self};

#[derive(Debug, Parser)]
#[clap(author, version, about)]
pub(crate) struct CommandLineArgs {
    #[clap(subcommand)]
    pub command: CommandType,
    #[command(flatten)]
    pub project_paths: ProjectPaths,
}

impl CommandLineArgs {
    pub(crate) fn generate_markdown_help() -> String {
        let options = MarkdownOptions::new()
            .show_footer(false)
            .title("Command-Line Help for `envio`".to_string());
        // clap-markdown puts an em dash between a command or flag and its help,
        // with no option to change it. The repo writes no em dash.
        clap_markdown::help_markdown_custom::<Self>(&options).replace("` \u{2014} ", "`: ")
    }
}

#[derive(Args, Debug, Clone)]
pub(crate) struct ProjectPaths {
    ///The directory of the project. Defaults to current dir ("./")
    #[arg(global = true, short, long)]
    pub directory: Option<String>,

    ///The config file path, resolved relative to the project directory. It can also be set via the `ENVIO_CONFIG` environment variable.
    #[arg(global = true, long, env = "ENVIO_CONFIG", default_value_t=String::from(DEFAULT_CONFIG_PATH))]
    pub config: String,
}

#[derive(Debug, Subcommand)]
pub(crate) enum CommandType {
    ///Create a new indexer
    #[command(before_long_help = crate::executor::init::init_help_preamble())]
    Init(InitArgs),

    /// Development commands for starting, stopping, and restarting the indexer. Runs codegen automatically before launching.
    Dev(DevArgs),

    /// Stop the local environment - delete the database and stop all processes (including Docker) for the current directory
    Stop,

    ///Generate indexing code from user-defined configuration & schema files
    Codegen,

    ///Prepare local environment for envio testing
    // #[clap(hide = true)]
    #[command(subcommand)]
    Local(LocalCommandTypes),

    ///Start the indexer. Runs codegen automatically before launching so the on-disk types stay in sync with `config.yaml` and `schema.graphql`.
    Start(StartArgs),

    ///Fetch raw Prometheus metrics from the running indexer's /metrics endpoint
    Metrics(MetricsArgs),

    ///Manage Envio-provided Claude Code skills under `.claude/skills/`
    #[command(subcommand)]
    Skills(SkillsSubcommand),

    ///Tools for people and AI agents (search-docs, fetch-docs). Run `envio tools help` for details
    #[command(subcommand)]
    Tools(ToolsSubcommand),

    ///Inspect the indexer config
    #[command(subcommand)]
    Config(ConfigSubcommand),

    #[clap(hide = true)]
    #[command(subcommand)]
    Script(Script),
}

#[derive(Debug, Subcommand)]
pub(crate) enum ConfigSubcommand {
    ///Print the resolved indexer config as JSON
    View,
}

#[derive(Debug, Subcommand)]
pub(crate) enum ToolsSubcommand {
    ///Full-text search over Envio docs; prints matching titles, URLs, and snippets. Pair with `fetch-docs` to read a hit in full.
    SearchDocs(SearchDocsArgs),
    ///Print the full markdown of a docs page by URL. Use a URL returned by `search-docs`.
    FetchDocs(FetchDocsArgs),
}

#[derive(Debug, Args)]
pub(crate) struct SearchDocsArgs {
    ///The search query
    pub query: String,
}

#[derive(Debug, Args)]
pub(crate) struct FetchDocsArgs {
    ///The full URL of the documentation page to fetch
    pub url: String,
}

#[derive(Debug, Subcommand)]
pub(crate) enum SkillsSubcommand {
    ///Re-extract every skill shipped by this CLI version, overwriting the
    ///matching directories under `<cwd>/.claude/skills/`. Skills not shipped
    ///by envio are left untouched.
    Update,
}

#[derive(Debug, Subcommand)]
#[expect(
    clippy::enum_variant_names,
    reason = "each variant name is the subcommand a developer types"
)]
pub(crate) enum Script {
    ///Print missing networks from the API
    PrintMissingNetworks,
    ///Print help into a markdown file
    PrintCliHelpMd,
    ///Print help into a markdown file
    #[command(subcommand)]
    PrintConfigJsonSchema(JsonSchema),
}

#[derive(Debug, Subcommand)]
pub(crate) enum JsonSchema {
    Evm,
    Fuel,
    Svm,
}

#[derive(Debug, Args)]
pub(crate) struct DevArgs {
    ///Force restart: clear all indexed data and re-index from scratch. Required when config/schema/ABI changes are incompatible with the existing indexer state.
    #[arg(short = 'r', long, action)]
    pub restart: bool,
}

#[derive(Debug, Args)]
pub(crate) struct StartArgs {
    ///Delete all indexed data and index it again from the start block. With `--chain`, only the
    ///named chains: every other chain keeps its data.
    ///
    ///With `--chain`, first stop the process that indexes these chains, or it keeps writing over
    ///the new data. `envio start --chain` processes of other chains can keep running. Changes to
    ///these chains in config.yaml take effect. Durable deliveries of these chains are sent again.
    ///Leave it out of a command that restarts on its own: every start with it deletes the data
    ///again.
    #[arg(short = 'r', long, action)]
    pub restart: bool,

    ///Index only this chain, leaving the others to their own `envio start --chain` processes.
    ///Repeat the flag for several chains.
    ///
    ///Only needed to place chains yourself. Requires a per-chain schema, migrated before any
    ///process starts, and a separate `ENVIO_INDEXER_PORT` per process. A chain added to
    ///config.yaml after the migration joins the database when its process names only that chain.
    #[arg(long = "chain", value_name = "CHAIN_ID")]
    pub chains: Vec<u64>,
}

#[derive(Debug, Args)]
pub(crate) struct MetricsArgs {
    #[command(subcommand)]
    pub subcommand: Option<MetricsSubcommand>,
}

#[derive(Debug, Subcommand)]
pub(crate) enum MetricsSubcommand {
    ///Fetch runtime metrics from the running indexer's /metrics/runtime endpoint
    Runtime,
}

#[derive(Debug, Subcommand)]
pub(crate) enum LocalCommandTypes {
    /// Local Envio environment commands
    #[command(subcommand)]
    Docker(LocalDockerSubcommands),
    /// Local Envio database commands
    #[command(subcommand)]
    DbMigrate(DbMigrateSubcommands),
}

#[derive(Subcommand, Debug, Clone)]
pub(crate) enum LocalDockerSubcommands {
    ///Start Docker containers (Postgres + Hasura) for local environment
    Up,
    ///Stop and remove Docker containers for local environment
    Down,
}

#[derive(Subcommand, Debug)]
pub(crate) enum DbMigrateSubcommands {
    ///Migrate latest schema to database
    Up,
    ///Drop all indexed data
    Down,
    ///Drop all indexed data and run migrations
    Setup,
}

#[derive(Args, Debug, Clone)]
pub(crate) struct InitArgs {
    ///The name of your project
    #[arg(global = true, short, long)]
    pub name: Option<String>,

    ///Initialization option for creating an indexer
    #[command(subcommand)]
    pub init_commands: Option<InitFlow>,

    ///The language used to write handlers
    #[arg(global = true, short = 'l', long = "language")]
    #[clap(value_enum)]
    pub language: Option<init_config::Language>,

    ///The package manager used for `install` and post-init build steps (default: pnpm)
    #[arg(global = true, long = "package-manager")]
    #[clap(value_enum)]
    pub package_manager: Option<init_config::PackageManager>,

    ///The Envio API token to be initialized in your templates .env file.
    ///Falls back to the `ENVIO_API_TOKEN` environment variable. Create one at
    ///https://envio.dev/app/api-tokens
    // The token is a secret, so render `[env: ENVIO_API_TOKEN]` in --help
    // without leaking its current value.
    #[arg(global = true, long, env = "ENVIO_API_TOKEN", hide_env_values = true)]
    pub api_token: Option<String>,
}

#[subenum(EvmInitFlowInteractive)]
#[derive(Subcommand, Debug, EnumIter, Display, EnumString, Clone)]
pub(crate) enum InitFlow {
    ///[Advanced] Initialize Evm indexer by importing config from a contract for a given chain
    #[subenum(EvmInitFlowInteractive)]
    #[strum(serialize = "Contract Import")]
    ContractImport(evm::ContractImportArgs),
    ///[Advanced] Initialize Evm indexer from an example template
    #[subenum(EvmInitFlowInteractive)]
    Template(evm::TemplateArgs),
    ///Initialization option for creating Svm indexer
    Svm {
        #[command(subcommand)]
        init_flow: Option<svm::InitFlow>,
    },
    ///Initialization option for creating Fuel indexer
    Fuel {
        #[command(subcommand)]
        init_flow: Option<fuel::InitFlow>,
    },
}

pub(crate) mod evm {
    use crate::{
        config_parsing::chain_helpers::{Network, NetworkWithExplorer},
        ecosystems::evm,
        init_config,
    };

    use anyhow::Context;
    use clap::{
        Args, Subcommand, ValueEnum,
        builder::{EnumValueParser, PossibleValue, TypedValueParser},
    };
    use std::ffi::OsStr;
    use std::str::FromStr;
    use strum::{Display, EnumIter, EnumString};

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct ContractImportArgs {
        ///Choose to import a contract from a local abi or
        ///using get values from an explorer using a contract address
        #[command(subcommand)]
        pub local_or_explorer: Option<LocalOrExplorerImport>,

        ///Contract address to generate the config from
        #[arg(global = true, short, long)]
        pub contract_address: Option<evm::address::Address>,

        ///If selected, prompt will not ask for additional contracts/addresses/chains
        #[arg(long, action)]
        pub single_contract: bool,

        ///If selected, prompt will not ask to confirm selection of events on a contract
        #[arg(long, action)]
        pub all_events: bool,
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct TemplateArgs {
        ///Name of the template to be used in initialization
        #[arg(short, long)]
        #[clap(value_enum)]
        pub template: Option<init_config::evm::Template>,
    }

    #[derive(Subcommand, Debug, EnumIter, EnumString, Display, Clone)]
    pub(crate) enum LocalOrExplorerImport {
        ///Initialize by pulling the contract ABI from a block explorer
        #[strum(serialize = "Block Explorer")]
        Explorer(ExplorerImportArgs),
        ///Initialize from a local json ABI file
        #[strum(serialize = "Local ABI")]
        Local(LocalImportArgs),
    }

    impl LocalOrExplorerImport {
        // Helper method to get flags from either variant
        pub(crate) fn get_flags(&self) -> (bool, bool) {
            match self {
                LocalOrExplorerImport::Explorer(args) => (args.all_events, args.single_contract),
                LocalOrExplorerImport::Local(args) => (args.all_events, args.single_contract),
            }
        }
    }

    /// Accepts a chain ID as well as the names clap lists.
    #[derive(Debug, Clone)]
    struct NetworkWithExplorerParser;

    impl TypedValueParser for NetworkWithExplorerParser {
        type Value = NetworkWithExplorer;

        fn parse_ref(
            &self,
            cmd: &clap::Command,
            arg: Option<&clap::Arg>,
            value: &OsStr,
        ) -> Result<Self::Value, clap::Error> {
            let by_id = value
                .to_str()
                .and_then(|value| value.parse().ok())
                .and_then(NetworkWithExplorer::from_repr);
            match by_id {
                Some(network) => Ok(network),
                None => EnumValueParser::new().parse_ref(cmd, arg, value),
            }
        }

        fn possible_values(&self) -> Option<Box<dyn Iterator<Item = PossibleValue> + '_>> {
            Some(Box::new(
                NetworkWithExplorer::value_variants()
                    .iter()
                    .filter_map(ValueEnum::to_possible_value),
            ))
        }
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct ExplorerImportArgs {
        ///Name or ID of the network to import the contract from
        #[arg(short, long, value_parser = NetworkWithExplorerParser)]
        pub blockchain: Option<NetworkWithExplorer>,

        ///API token for the block explorer
        #[arg(long)]
        pub api_token: Option<String>,

        ///If selected, prompt will not ask for additional contracts/addresses/chains
        #[arg(long, action)]
        pub single_contract: bool,

        ///If selected, prompt will not ask to confirm selection of events on a contract
        #[arg(long, action)]
        pub all_events: bool,
    }

    #[derive(Debug, Clone)]
    pub(crate) enum NetworkOrChainId {
        NetworkName(Network),
        ChainId(u64),
    }

    impl From<NetworkOrChainId> for u64 {
        fn from(value: NetworkOrChainId) -> Self {
            match value {
                NetworkOrChainId::ChainId(val) => val,
                NetworkOrChainId::NetworkName(name) => name as u64,
            }
        }
    }

    impl FromStr for NetworkOrChainId {
        type Err = anyhow::Error;

        fn from_str(s: &str) -> Result<Self, Self::Err> {
            let res_network: Result<Network, _> = s.parse();

            match res_network {
                Ok(n) => Ok(NetworkOrChainId::NetworkName(n)),
                Err(_) => {
                    let chain_id: u64 = s.parse().context("Invalid network name or id")?;
                    Ok(NetworkOrChainId::ChainId(chain_id))
                }
            }
        }
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct LocalImportArgs {
        ///The path to a json abi file
        #[arg(short, long)]
        pub abi_file: Option<String>,
        ///The name of the contract
        #[arg(long)]
        pub contract_name: Option<String>,

        ///Name or ID of the contract network
        #[arg(short, long)]
        pub blockchain: Option<NetworkOrChainId>,

        ///The rpc url to use if the network id used is unsupported by our hypersync
        #[arg(short, long)]
        pub rpc_url: Option<String>,

        ///The start block to use on this network
        #[arg(short, long)]
        pub start_block: Option<u64>,

        ///If selected, prompt will not ask for additional contracts/addresses/chains
        #[arg(long, action)]
        pub single_contract: bool,

        ///If selected, prompt will not ask to confirm selection of events on a contract
        #[arg(long, action)]
        pub all_events: bool,
    }
}

pub(crate) mod fuel {
    use clap::{Args, Subcommand};
    use strum::{Display, EnumIter, EnumString};

    use crate::{ecosystems::fuel, init_config};

    #[derive(Subcommand, Debug, EnumIter, Display, EnumString, Clone)]
    pub(crate) enum InitFlow {
        ///Initialize Fuel indexer by importing config from a contract for a given chain
        #[strum(serialize = "Contract Import")]
        ContractImport(ContractImportArgs),
        ///Initialize Fuel indexer from an example template
        Template(TemplateArgs),
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct ContractImportArgs {
        ///Choose to import a contract from a local abi or
        ///using get values from an explorer using a contract address
        #[command(subcommand)]
        pub local_or_explorer: Option<LocalOrExplorerImport>,

        ///Contract address to generate the config from
        #[arg(global = true, short, long)]
        pub contract_address: Option<fuel::address::Address>,

        ///If selected, prompt will not ask for additional contracts/addresses/chains
        #[arg(long, action)]
        pub single_contract: bool,

        ///If selected, prompt will not ask to confirm selection of events on a contract
        #[arg(long, action)]
        pub all_events: bool,
    }

    #[derive(Subcommand, Debug, EnumIter, EnumString, Display, Clone)]
    pub(crate) enum LocalOrExplorerImport {
        // Not supported https://forum.fuel.network/t/get-abi-by-contract-address/5535
        // ///Initialize by pulling the contract ABI from a block explorer
        // #[strum(serialize = "Block Explorer")]
        // Explorer(ExplorerImportArgs),
        // ----
        ///Initialize from a local json ABI file
        #[strum(serialize = "Local ABI")]
        Local(LocalImportArgs),
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct LocalImportArgs {
        ///The path to a json abi file
        #[arg(short, long)]
        pub abi_file: Option<String>,
        ///The name of the contract
        #[arg(long)]
        pub contract_name: Option<String>,
        ///Which Fuel network to use
        #[arg(short, long)]
        pub blockchain: Option<crate::init_config::fuel::Network>,
        ///If selected, prompt will not ask for additional contracts/addresses/chains
        #[arg(long, action)]
        pub single_contract: bool,
        ///If selected, prompt will not ask to confirm selection of events on a contract
        #[arg(long, action)]
        pub all_events: bool,
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct TemplateArgs {
        ///Name of the template to be used in initialization
        #[arg(short, long)]
        #[clap(value_enum)]
        pub template: Option<init_config::fuel::Template>,
    }
}

pub(crate) mod svm {
    use clap::{Args, Subcommand};
    use strum::{Display, EnumIter, EnumString};

    use crate::init_config;

    #[derive(Subcommand, Debug, EnumIter, Display, EnumString, Clone)]
    pub(crate) enum InitFlow {
        ///Initialize Svm indexer from an example template
        Template(TemplateArgs),
    }

    #[derive(Args, Debug, Default, Clone)]
    pub(crate) struct TemplateArgs {
        ///Name of the template to be used in initialization
        #[arg(short, long)]
        #[clap(value_enum)]
        pub template: Option<init_config::svm::Template>,
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use clap::CommandFactory;
    use pretty_assertions::assert_eq;
    use std::path::PathBuf;

    #[test]
    fn check_cli_help_md_is_up_to_date() {
        let md_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("CommandLineHelp.md");
        let md_current =
            std::fs::read_to_string(md_path).expect("Failed reading CommandLineHelp.md");

        let md_output = CommandLineArgs::generate_markdown_help();

        //current is trimmed because then print command
        //adds a line at the end of the md file
        assert_eq!(
            md_current.trim(),
            md_output.trim(),
            "Please run 'make update-generated-docs'"
        );
    }

    #[test]
    fn envio_help_snapshot() {
        let mut cmd = CommandLineArgs::command().version("0.0.0-test");
        let rendered = cmd.render_help().to_string();
        insta::assert_snapshot!(rendered);
    }

    #[test]
    fn envio_init_help_snapshot() {
        let mut cmd = CommandLineArgs::command();
        let init_cmd = cmd
            .find_subcommand_mut("init")
            .expect("init subcommand exists");
        let rendered = init_cmd.render_long_help().to_string();
        insta::assert_snapshot!(rendered);
    }

    #[test]
    fn envio_tools_help_snapshot() {
        let mut cmd = CommandLineArgs::command();
        let tools_cmd = cmd
            .find_subcommand_mut("tools")
            .expect("tools subcommand exists");
        let rendered = tools_cmd.render_help().to_string();
        insta::assert_snapshot!(rendered);
    }
}
