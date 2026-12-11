mod evm_prompts;
mod fuel_prompts;
mod inquire_helpers;
mod shared_prompts;
mod svm_prompts;
pub(crate) mod validation;

use super::{
    clap_definitions::{self, InitArgs, ProjectPaths},
    init_config::{self, InitConfig},
};
use crate::{
    clap_definitions::InitFlow,
    constants::project_paths::DEFAULT_PROJECT_ROOT_PATH,
    init_config::{evm, fuel, Ecosystem},
};
use anyhow::{Context, Result};
use inquire::{Password, PasswordDisplayMode, Select, Text};
use strum::{Display, EnumIter, IntoEnumIterator};
use validation::{
    check_folder_can_hold_project, contains_no_whitespace_validator,
    folder_can_hold_project_validator, is_valid_folder_name, is_valid_foldername_inquire_validator,
};
pub(crate) use validation::{existing_file_handling, ExistingFile};

#[derive(Clone, Debug, Display, PartialEq, EnumIter)]
enum EcosystemOption {
    Evm,
    Svm,
    Fuel,
}

/// Flattened EVM initialization options shown in a single prompt
#[derive(Clone, Debug, Display)]
enum EvmInitOption {
    #[strum(serialize = "From Address - Lookup ABI from block explorer")]
    ContractImportExplorer,
    #[strum(serialize = "From ABI File - Use your own ABI file")]
    ContractImportLocal,
    #[strum(serialize = "Template: ERC20")]
    TemplateErc20,
    #[strum(serialize = "Template: Greeter")]
    TemplateGreeter,
    #[strum(serialize = "Feature: External Calls")]
    FeatureExternalCalls,
    #[strum(serialize = "Feature: Factory Contract")]
    FeatureFactory,
}

impl EvmInitOption {
    fn all_options() -> Vec<Self> {
        vec![
            Self::ContractImportExplorer,
            Self::ContractImportLocal,
            Self::TemplateErc20,
            Self::TemplateGreeter,
            Self::FeatureExternalCalls,
            Self::FeatureFactory,
        ]
    }
}

/// Flattened Fuel initialization options shown in a single prompt
#[derive(Clone, Debug, Display)]
enum FuelInitOption {
    #[strum(serialize = "From ABI File - Use your own ABI file")]
    ContractImportLocal,
    #[strum(serialize = "Template: Greeter")]
    TemplateGreeter,
}

impl FuelInitOption {
    fn all_options() -> Vec<Self> {
        vec![Self::ContractImportLocal, Self::TemplateGreeter]
    }
}

/// Main entry point for ecosystem selection, from CLI args or interactive prompts.
async fn prompt_ecosystem(cli_init_flow: Option<InitFlow>) -> Result<Ecosystem> {
    match cli_init_flow {
        Some(init_flow) => get_ecosystem_from_cli(init_flow).await,
        None => get_ecosystem_from_prompt().await,
    }
}

/// Get ecosystem from CLI arguments
async fn get_ecosystem_from_cli(init_flow: InitFlow) -> Result<Ecosystem> {
    match init_flow {
        InitFlow::Fuel { init_flow } => get_fuel_ecosystem(init_flow).await,
        InitFlow::Svm { init_flow } => get_svm_ecosystem(init_flow),
        InitFlow::Template(args) => Ok(Ecosystem::Evm {
            init_flow: evm::InitFlow::Template(args.template.unwrap_or(evm::Template::Greeter)),
        }),
        InitFlow::ContractImport(args) => Ok(Ecosystem::Evm {
            init_flow: evm_prompts::prompt_contract_import_init_flow(args).await?,
        }),
    }
}

/// Get ecosystem from interactive prompts
async fn get_ecosystem_from_prompt() -> Result<Ecosystem> {
    let ecosystem_option = Select::new(
        "Choose blockchain ecosystem",
        EcosystemOption::iter().collect(),
    )
    .prompt()
    .context("Failed prompting for blockchain ecosystem")?;

    match ecosystem_option {
        EcosystemOption::Evm => prompt_evm_init_option().await,
        EcosystemOption::Fuel => prompt_fuel_init_option().await,
        EcosystemOption::Svm => Ok(Ecosystem::Svm {
            init_flow: svm_prompts::prompt_template_init_flow(
                clap_definitions::svm::TemplateArgs { template: None },
            )?,
        }),
    }
}

/// Get Fuel ecosystem from CLI args or prompt
async fn get_fuel_ecosystem(
    init_flow: Option<clap_definitions::fuel::InitFlow>,
) -> Result<Ecosystem> {
    match init_flow {
        Some(clap_definitions::fuel::InitFlow::Template(args)) => Ok(Ecosystem::Fuel {
            init_flow: fuel_prompts::prompt_template_init_flow(args)?,
        }),
        Some(clap_definitions::fuel::InitFlow::ContractImport(args)) => Ok(Ecosystem::Fuel {
            init_flow: fuel_prompts::prompt_contract_import_init_flow(args).await?,
        }),
        None => prompt_fuel_init_option().await,
    }
}

/// Get SVM ecosystem from CLI args (SVM only has template options)
fn get_svm_ecosystem(init_flow: Option<clap_definitions::svm::InitFlow>) -> Result<Ecosystem> {
    Ok(match init_flow {
        Some(clap_definitions::svm::InitFlow::Template(args)) => Ecosystem::Svm {
            init_flow: svm_prompts::prompt_template_init_flow(args)?,
        },
        None => Ecosystem::Svm {
            init_flow: crate::init_config::svm::InitFlow::Template(
                crate::init_config::svm::Template::UsdcTransfers,
            ),
        },
    })
}

/// Prompt for EVM initialization with flattened options
async fn prompt_evm_init_option() -> Result<Ecosystem> {
    let selected = Select::new(
        "Choose an initialization option",
        EvmInitOption::all_options(),
    )
    .prompt()
    .context("Failed prompting for EVM initialization option")?;

    let init_flow = match selected {
        EvmInitOption::ContractImportExplorer => {
            evm_prompts::prompt_contract_import_init_flow(
                clap_definitions::evm::ContractImportArgs {
                    local_or_explorer: Some(
                        clap_definitions::evm::LocalOrExplorerImport::Explorer(
                            clap_definitions::evm::ExplorerImportArgs::default(),
                        ),
                    ),
                    ..Default::default()
                },
            )
            .await?
        }
        EvmInitOption::ContractImportLocal => {
            evm_prompts::prompt_contract_import_init_flow(
                clap_definitions::evm::ContractImportArgs {
                    local_or_explorer: Some(clap_definitions::evm::LocalOrExplorerImport::Local(
                        clap_definitions::evm::LocalImportArgs::default(),
                    )),
                    ..Default::default()
                },
            )
            .await?
        }
        EvmInitOption::TemplateErc20 => evm::InitFlow::Template(evm::Template::Erc20),
        EvmInitOption::TemplateGreeter => evm::InitFlow::Template(evm::Template::Greeter),
        EvmInitOption::FeatureExternalCalls => {
            evm::InitFlow::Template(evm::Template::FeatureExternalCalls)
        }
        EvmInitOption::FeatureFactory => evm::InitFlow::Template(evm::Template::FeatureFactory),
    };

    Ok(Ecosystem::Evm { init_flow })
}

/// Prompt for Fuel initialization with flattened options
async fn prompt_fuel_init_option() -> Result<Ecosystem> {
    let selected = Select::new(
        "Choose an initialization option",
        FuelInitOption::all_options(),
    )
    .prompt()
    .context("Failed prompting for Fuel initialization option")?;

    let init_flow = match selected {
        FuelInitOption::ContractImportLocal => {
            fuel_prompts::prompt_contract_import_init_flow(
                clap_definitions::fuel::ContractImportArgs::default(),
            )
            .await?
        }
        FuelInitOption::TemplateGreeter => fuel::InitFlow::Template(fuel::Template::Greeter),
    };

    Ok(Ecosystem::Fuel { init_flow })
}

#[derive(Debug, Clone, strum::Display, strum::EnumIter, strum::EnumString)]
enum ApiTokenInput {
    #[strum(serialize = "Create a new API token (Opens https://envio.dev/app/api-tokens)")]
    Create,
    #[strum(serialize = "Add an existing API token")]
    AddExisting,
}

pub(crate) async fn prompt_missing_init_args(
    init_args: InitArgs,
    project_paths: &ProjectPaths,
    is_non_interactive: bool,
) -> Result<InitConfig> {
    let directory: String = match &project_paths.directory {
        Some(args_directory) => {
            // `--directory` can be a path (e.g. `/tmp/foo/bar`); validate each
            // segment against the per-folder rules so an apostrophe or other
            // shell-unsafe char in any component fails fast.
            let has_invalid_component =
                std::path::Path::new(args_directory)
                    .components()
                    .any(|c| match c {
                        std::path::Component::Normal(s) => {
                            s.to_str().is_none_or(|s| !is_valid_folder_name(s))
                        }
                        std::path::Component::Prefix(_)
                        | std::path::Component::RootDir
                        | std::path::Component::CurDir
                        | std::path::Component::ParentDir => false,
                    });
            if has_invalid_component {
                anyhow::bail!(
                    "Invalid --directory value {args_directory:?}: folder names cannot contain \
                     any of: / \\ : * ? \" ' < > |, and cannot be empty."
                );
            }
            check_folder_can_hold_project(args_directory).map_err(anyhow::Error::msg)?;
            args_directory.clone()
        }
        None => {
            if is_non_interactive {
                anyhow::bail!(
                    "Running non-interactively but no project directory was provided. Pass \
                     `--directory <name>` (or `-d <name>`) to set where the indexer is created."
                );
            }
            Text::new("Specify a folder name (ENTER to skip): ")
                .with_default(DEFAULT_PROJECT_ROOT_PATH)
                .with_validator(is_valid_foldername_inquire_validator)
                .with_validator(contains_no_whitespace_validator)
                .with_validator(folder_can_hold_project_validator)
                .prompt()?
        }
    };

    let name: String = match init_args.name {
        Some(args_name) => args_name,
        None => {
            if directory == DEFAULT_PROJECT_ROOT_PATH {
                "envio-indexer".to_string()
            } else {
                directory.clone()
            }
        }
    };

    let ecosystem = prompt_ecosystem(init_args.init_commands)
        .await
        .context("Failed getting template")?;

    let api_token: Option<String> = match init_args.api_token {
        Some(k) => Ok::<_, anyhow::Error>(Some(k)),
        None if ecosystem.uses_hypersync() => {
            if is_non_interactive {
                anyhow::bail!(
                    "Running non-interactively but no Envio API token was provided. Pass \
                     `--api-token <token>` or set the ENVIO_API_TOKEN environment variable. \
                     Create one at https://envio.dev/app/api-tokens."
                );
            }
            let select = Select::new(
                "Add an Envio API token to your .env file?",
                ApiTokenInput::iter().collect(),
            )
            .prompt()
            .context("Prompting for add API token")?;

            let token_prompt = Password::new("Add your API token: ")
                .with_display_mode(PasswordDisplayMode::Masked)
                .without_confirmation()
                .with_help_message("See tokens at: https://envio.dev/app/api-tokens");

            match select {
                ApiTokenInput::Create => {
                    open::that_detached("https://envio.dev/app/api-tokens")?;
                    Ok(token_prompt
                        .prompt_skippable()
                        .context("Prompting for create token")?)
                }
                ApiTokenInput::AddExisting => Ok(token_prompt
                    .prompt_skippable()
                    .context("Prompting for add existing token")?),
            }
        }
        None => Ok(None),
    }
    .context("Prompting for API Token")?;

    let package_manager = init_args
        .package_manager
        .unwrap_or_else(init_config::PackageManager::resolve_default);

    Ok(InitConfig {
        name,
        directory,
        ecosystem,
        api_token,
        package_manager,
    })
}
