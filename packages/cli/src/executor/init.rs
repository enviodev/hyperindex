use crate::{
    cli_args::{
        clap_definitions::{InitArgs, ProjectPaths},
        init_config::{self, Ecosystem},
        interactive_init::prompt_missing_init_args,
    },
    codegen::{contract_import_templates, init_templates::InitTemplates},
    commands,
    config_parsing::{
        entity_parsing::Schema,
        human_config::HumanConfig,
        system_config::{get_envio_version, SystemConfig},
    },
    project_paths::ParsedProjectPaths,
    template_dirs::TemplateDirs,
    utils::file_system,
};
use anyhow::{Context, Result};

use std::fs;
use std::io::{IsTerminal, Write};
use std::path::Path;

/// Exit code used when `envio init` short-circuits with an agent prompt.
/// Distinct from 1 (generic failure) so coding agents can tell "the user
/// needs to take a follow-up step" from "the command actually failed".
pub(crate) const AGENTIC_INIT_EXIT_CODE: i32 = 2;

pub(crate) async fn run_init_args(
    init_args: InitArgs,
    project_paths: &ProjectPaths,
    envio_package_dir: Option<&str>,
) -> Result<()> {
    let template_dirs = TemplateDirs::new();

    // When no subcommand is given and we detect we're being driven by an AI
    // agent (or otherwise running non-interactively), short-circuit with an
    // agent-readable prompt instead of stalling on an `inquire` Select that
    // can't be answered.
    //
    // Writing straight to stderr + `process::exit` keeps the prompt pristine:
    // routing it through `anyhow::bail!` would pass it through the JS host's
    // `Logger.error`, which wraps the message in a log line's envelope and
    // buries the steps the agent needs to read.
    let is_non_interactive = !crate::indexer_env::shows_progress_display(
        crate::env::var("ENVIO_TUI")
            .as_deref()
            .and_then(crate::indexer_env::parse_bool),
        &crate::env::var,
        &crate::indexer_env::Terminal {
            stdout_is_tty: std::io::stdout().is_terminal(),
        },
    );
    if init_args.init_commands.is_none() && is_non_interactive {
        let prompt = agentic_init_prompt(init_args.api_token.is_some());
        let mut stderr = std::io::stderr().lock();
        let _ = stderr.write_all(prompt.as_bytes());
        let _ = stderr.flush();
        std::process::exit(AGENTIC_INIT_EXIT_CODE);
    }

    //get_init_args_interactive opens an interactive cli for required args to be selected
    //if they haven't already been
    let init_config = prompt_missing_init_args(init_args, project_paths, is_non_interactive)
        .await
        .context("Failed during interactive input")?;

    let parsed_project_paths = ParsedProjectPaths::try_from(init_config.clone())
        .context("Failed parsing paths from interactive input")?;
    // The project is written to a staging folder first, so a file already in
    // the project folder stops init before anything there changes.
    let staging_dir = tempfile::tempdir().context("Failed creating a temporary folder")?;
    let staged_paths = ParsedProjectPaths::default_with_root(
        staging_dir
            .path()
            .to_str()
            .context("The temporary folder path is not valid UTF-8")?,
    )?;

    match &init_config.ecosystem {
        Ecosystem::Fuel {
            init_flow: init_config::fuel::InitFlow::Template(template),
        } => {
            template_dirs
                .get_and_extract_template(template, &staged_paths.project_root)
                .context(format!(
                    "Failed initializing Fuel template {} at path {:?}",
                    template, staged_paths.project_root,
                ))?;
        }
        Ecosystem::Svm {
            init_flow: init_config::svm::InitFlow::Template(template),
        } => {
            template_dirs
                .get_and_extract_template(template, &staged_paths.project_root)
                .context(format!(
                    "Failed initializing Svm template {} at path {:?}",
                    template, staged_paths.project_root,
                ))?;
        }
        Ecosystem::Evm {
            init_flow: init_config::evm::InitFlow::Template(template),
        } => {
            template_dirs
                .get_and_extract_template(template, &staged_paths.project_root)
                .context(format!(
                    "Failed initializing Evm template {} at path {:?}",
                    template, staged_paths.project_root,
                ))?;
        }
        Ecosystem::Fuel {
            init_flow: init_config::fuel::InitFlow::ContractImport(contract_import_selection),
        } => {
            let fuel_config = contract_import_selection.to_human_config(&init_config);

            let addresses = fuel_config
                .chains
                .iter()
                .filter_map(|chain| chain.contracts.as_ref())
                .flatten()
                .flat_map(|contract| contract.address.iter().cloned());

            // TODO: Allow parsed paths to not depend on a written config.yaml file in file system
            file_system::write_file_string_to_system(
                crate::config_parsing::human_config::quote_known_addresses(
                    fuel_config.to_string(),
                    addresses,
                ),
                staged_paths.project_root.join("config.yaml"),
            )
            .await
            .context("Failed writing imported config.yaml")?;

            for selected_contract in &contract_import_selection.contracts {
                file_system::write_file_string_to_system(
                    selected_contract.abi.raw.clone(),
                    staged_paths
                        .project_root
                        .join(selected_contract.get_vendored_abi_file_path()),
                )
                .await
                .context(format!(
                    "Failed vendoring ABI file for {} contract",
                    selected_contract.name
                ))?;
            }

            //Use an empty schema config to generate auto_schema_handler_template
            //After it's been generated, the schema exists and codegen can parse it/use it
            let system_config = SystemConfig::from_human_config(
                HumanConfig::Fuel(fuel_config),
                Schema::empty(),
                &staged_paths,
            )
            .context("Failed parsing config")?;

            let auto_schema_handler_template =
                contract_import_templates::AutoSchemaHandlerTemplate::try_from(
                    system_config,
                    init_config.api_token.clone(),
                )
                .context("Failed converting config to auto auto_schema_handler_template")?;

            template_dirs
                .get_and_extract_blank_template(&staged_paths.project_root)
                .context(format!(
                    "Failed initializing blank template for Contract Import at path {:?}",
                    staged_paths.project_root,
                ))?;

            auto_schema_handler_template
                .generate_contract_import_templates(
                    &staged_paths.project_root,
                    true, // is_fuel
                )
                .context(
                    "Failed generating contract import templates for schema and event handlers.",
                )?;
        }

        Ecosystem::Evm {
            init_flow: init_config::evm::InitFlow::ContractImport(auto_config_selection),
        } => {
            let evm_config = auto_config_selection
                .to_human_config(&init_config)
                .context("Failed to converting auto config selection into config.yaml")?;

            let addresses = evm_config
                .chains
                .iter()
                .filter_map(|chain| chain.contracts.as_ref())
                .flatten()
                .flat_map(|contract| contract.address.iter().cloned());

            // TODO: Allow parsed paths to not depend on a written config.yaml file in file system
            file_system::write_file_string_to_system(
                crate::config_parsing::human_config::quote_known_addresses(
                    evm_config.to_string(),
                    addresses,
                ),
                staged_paths.project_root.join("config.yaml"),
            )
            .await
            .context("failed writing imported config.yaml")?;

            //Use an empty schema config to generate auto_schema_handler_template
            //After it's been generated, the schema exists and codegen can parse it/use it
            let system_config = SystemConfig::from_human_config(
                HumanConfig::Evm(evm_config),
                Schema::empty(),
                &staged_paths,
            )
            .context("Failed parsing config")?;

            let auto_schema_handler_template =
                contract_import_templates::AutoSchemaHandlerTemplate::try_from(
                    system_config,
                    init_config.api_token.clone(),
                )
                .context("Failed converting config to auto auto_schema_handler_template")?;

            template_dirs
                .get_and_extract_blank_template(&staged_paths.project_root)
                .context(format!(
                    "Failed initializing blank template for Contract Import at path {:?}",
                    staged_paths.project_root,
                ))?;

            auto_schema_handler_template
                .generate_contract_import_templates(
                    &staged_paths.project_root,
                    false, // is_fuel
                )
                .context(
                    "Failed generating contract import templates for schema and event handlers.",
                )?;
        }
    }

    let envio_version = get_envio_version(envio_package_dir)?;

    let extra_dependencies = match &init_config.ecosystem {
        Ecosystem::Evm {
            init_flow:
                init_config::evm::InitFlow::Template(init_config::evm::Template::FeatureExternalCalls),
        } => vec![("viem".to_string(), "2.54.0".to_string())],
        _ => vec![],
    };

    let init_template = InitTemplates::new(
        init_config.name.clone(),
        envio_version.clone(),
        init_config.api_token,
        extra_dependencies,
    );

    let project_root = &staged_paths.project_root;
    fs::write(project_root.join(".env"), init_template.render_env())
        .context("Failed writing .env")?;
    fs::write(
        project_root.join("package.json"),
        init_template.render_package_json(),
    )
    .context("Failed writing package.json")?;

    let pm = init_config.package_manager;
    let readme_path = project_root.join("README.md");
    if let Ok(readme) = fs::read_to_string(&readme_path) {
        fs::write(&readme_path, pm.rewrite_commands(&readme))
            .context("Failed writing README.md")?;
    }
    let skills_dir = project_root.join(".claude").join("skills");
    if skills_dir.is_dir() {
        super::skills::rewrite_commands_in_markdown(&skills_dir, pm)?;
    }
    let workflows_dir = project_root.join(".github").join("workflows");
    fs::create_dir_all(&workflows_dir).context("Failed creating .github/workflows")?;
    fs::write(
        workflows_dir.join("test.yaml"),
        crate::codegen::init_templates::render_test_workflow(pm),
    )
    .context("Failed writing .github/workflows/test.yaml")?;

    move_staged_project(
        &staged_paths.project_root,
        &parsed_project_paths.project_root,
    )?;

    println!("Project template ready");
    println!("Running codegen");

    let config = SystemConfig::parse_from_project_files(&parsed_project_paths)
        .context("Failed parsing config")?;

    commands::codegen::run_codegen(&config).await?;

    println!("Installing dependencies with {}...", pm);
    commands::pm::install(pm, &parsed_project_paths.project_root)
        .await
        .context("Failed installing project dependencies")?;

    // Initialize git repository (non-fatal if it fails)
    match commands::git::init(&parsed_project_paths.project_root).await {
        Ok(true) => println!("Initialized a new git repository."),
        Ok(false) => {} // Already inside a git repo, nothing to report
        Err(e) => eprintln!("Warning: Failed to initialize git repository: {}", e),
    }

    print!(
        "{}",
        next_steps_message(&parsed_project_paths.project_root, pm)
    );

    Ok(())
}

/// Files a project folder often holds already. Init adds its lines to them
/// rather than refusing the folder.
const MERGED_FILES: [&str; 2] = [".env", ".gitignore"];

/// Moves the project written to `staged_root` into `project_root`, which may
/// already hold files. Any path init writes that is already taken, other than
/// `MERGED_FILES`, stops it before `project_root` changes.
fn move_staged_project(staged_root: &Path, project_root: &Path) -> Result<()> {
    if project_root.exists() && !project_root.is_dir() {
        anyhow::bail!(
            "{project_root:?} is a file. Pick a folder for the indexer, then run envio init again."
        );
    }
    let staged_entries = list_entries(staged_root)?;
    let taken: Vec<String> = staged_entries
        .iter()
        .filter(|(relative_path, is_dir)| {
            let destination = project_root.join(relative_path);
            let is_merged = MERGED_FILES
                .iter()
                .any(|merged| relative_path.as_os_str() == *merged);
            if *is_dir {
                destination.exists() && !destination.is_dir()
            } else {
                destination.exists() && !(is_merged && destination.is_file())
            }
        })
        .map(|(relative_path, _)| relative_path.display().to_string())
        .collect();
    if !taken.is_empty() {
        anyhow::bail!(
            "The folder {project_root:?} already has files that envio init writes: {}. Move them \
             out of the way or pick another folder, then run envio init again.",
            taken.join(", ")
        );
    }

    fs::create_dir_all(project_root)
        .with_context(|| format!("Failed creating the folder {project_root:?}"))?;
    for (relative_path, is_dir) in staged_entries {
        let source = staged_root.join(&relative_path);
        let destination = project_root.join(&relative_path);
        if is_dir {
            fs::create_dir_all(&destination)
                .with_context(|| format!("Failed creating {destination:?}"))?;
        } else if destination.exists() {
            let existing = fs::read_to_string(&destination)
                .with_context(|| format!("Failed reading {destination:?}"))?;
            let added = fs::read_to_string(&source)
                .with_context(|| format!("Failed reading {source:?}"))?;
            let merged = append_missing_lines(&existing, &added);
            if merged != existing {
                fs::write(&destination, merged)
                    .with_context(|| format!("Failed writing {destination:?}"))?;
                println!(
                    "Added the indexer's lines to your existing {}",
                    relative_path.display()
                );
            }
        } else {
            fs::copy(&source, &destination)
                .with_context(|| format!("Failed writing {destination:?}"))?;
        }
    }
    Ok(())
}

/// Every file and folder under `root`, relative to it, each folder before
/// what it holds.
fn list_entries(root: &Path) -> Result<Vec<(std::path::PathBuf, bool)>> {
    let mut entries = Vec::new();
    let mut folders = vec![std::path::PathBuf::new()];
    while let Some(folder) = folders.pop() {
        let mut children = fs::read_dir(root.join(&folder))
            .with_context(|| format!("Failed reading {:?}", root.join(&folder)))?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<std::io::Result<Vec<_>>>()?;
        children.sort();
        for name in children {
            let relative_path = folder.join(name);
            let is_dir = root.join(&relative_path).is_dir();
            if is_dir {
                folders.push(relative_path.clone());
            }
            entries.push((relative_path, is_dir));
        }
    }
    Ok(entries)
}

/// `existing` with the lines of `added` it lacks appended. A `KEY=value` line
/// counts as present when `existing` already assigns `KEY`, so a value the
/// user set is never replaced. Unchanged when only comments are missing.
fn append_missing_lines(existing: &str, added: &str) -> String {
    fn assigned_key(line: &str) -> Option<&str> {
        line.split_once('=')
            .map(|(key, _)| key.trim())
            .filter(|key| !key.is_empty() && !key.starts_with('#'))
    }
    let is_present = |line: &str| {
        existing.lines().any(|existing_line| {
            existing_line == line
                || assigned_key(line).is_some_and(|key| assigned_key(existing_line) == Some(key))
        })
    };
    let missing: Vec<&str> = added.lines().filter(|line| !is_present(line)).collect();
    let mut merged = existing.to_string();
    // A comment explains a line next to it, so comments alone add nothing.
    let is_comment_or_blank = |line: &&str| line.trim().is_empty() || line.starts_with('#');
    if missing.iter().all(is_comment_or_blank) {
        return merged;
    }
    if !merged.is_empty() && !merged.ends_with('\n') {
        merged.push('\n');
    }
    for line in missing {
        merged.push_str(line);
        merged.push('\n');
    }
    merged
}

fn next_steps_message(project_root: &Path, pm: init_config::PackageManager) -> String {
    use std::fmt::Write;

    let mut out = String::new();
    out.push('\n');
    out.push_str("Your indexer is ready! Pick how you'd like to run it:\n");
    out.push('\n');

    let in_current_dir = project_root
        .components()
        .all(|c| matches!(c, std::path::Component::CurDir));
    let prefix = if in_current_dir {
        String::new()
    } else {
        format!(
            "cd {} && ",
            shell_quote(&project_root.display().to_string())
        )
    };
    let [test, dev, start] = ["test", "dev", "start"].map(|script| pm.run_script_command(script));
    let width = start.len();

    let _ = writeln!(
        out,
        "  1. {prefix}{test:<width$}   # run the tests (recommended for AI)"
    );
    let _ = writeln!(out, "  2. {prefix}{dev:<width$}   # run locally");
    let _ = writeln!(out, "  3. {prefix}{start:<width$}   # run in production");

    out
}

/// Inputs that decide whether `envio init` should print an agentic prompt
/// instead of opening interactive selects. Pulled into a struct so tests can
/// drive the logic without touching the real process env / TTY.
///
/// `--help` preamble for `envio init`, shown before clap's generated usage.
/// Agents reflexively probe `--help` before running a command; leading with the
/// zero-arg quick start keeps them on the supported path instead of the
/// advanced subcommands. The detailed plan is left to the bare command, which
/// prints it once the agent actually runs `envio init`.
pub(crate) fn init_help_preamble() -> String {
    let mut out = String::new();
    out.push_str("Quick start, run with no arguments:\n\n  pnpx envio init\n\n");
    out.push_str(
        "Guided step-by-step for humans and AI agents. Reach for the subcommands below only when \
         you already know exactly what you want.\n",
    );
    out
}

fn agentic_init_prompt(has_api_token: bool) -> String {
    use std::fmt::Write;

    let mut out = String::new();
    out.push_str(
        "Welcome to Envio Indexer! Let's set up an indexer that will become a reliable blockchain \
         backend you trust, love, and own.\n\n",
    );
    out.push_str("Leave the rest to your favorite agent:\n\n");

    let mut step = 1;
    if !has_api_token {
        let _ = writeln!(
            out,
            "  {step}. ENVIO_API_TOKEN is not set. Ask the user to create one at \
             https://envio.dev/app/api-tokens and provide it to the session before continuing."
        );
        step += 1;
    }
    let _ = writeln!(
        out,
        "  {step}. Prompt the user for the project intent if it is missing from context (what \
         should the indexer track and surface?)."
    );
    step += 1;
    let _ = writeln!(
        out,
        "  {step}. Determine the chain, contract, and addresses needed to produce that result. \
         Use web search or block-explorer tool calls when the user hasn't supplied them."
    );
    step += 1;
    let _ = writeln!(out, "  {step}. To continue, call:");
    out.push('\n');
    out.push_str("pnpx envio init contract-import explorer \\\n");
    out.push_str("  -n ${indexer-name} \\\n");
    out.push_str("  -c ${address} \\\n");
    out.push_str("  -b ${chainId} \\\n");
    out.push_str("  --single-contract \\\n");
    out.push_str("  --all-events \\\n");
    out.push_str("  -d ${directory}\n");
    out.push('\n');
    out.push_str(
        "Then `cd ${directory}` and run `pnpm test`. Don't hand the project off yet: keep \
         iterating on the indexer with a TDD loop (extend tests, run them, fix handlers) until \
         the user's goal is met.\n",
    );
    out
}

/// Leave alphanumeric paths unquoted; single-quote anything containing chars
/// the shell would interpret (spaces, `$`, backticks, `&`, `;`, etc.) so the
/// printed `cd <path>` is safe to paste. Folder name validation rejects `'`,
/// so a plain single-quote wrap is sufficient.
fn shell_quote(s: &str) -> String {
    let safe = !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
    if safe {
        s.to_string()
    } else {
        format!("'{s}'")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli_args::init_config::PackageManager;

    #[test]
    fn next_steps_in_subdir() {
        insta::assert_snapshot!(next_steps_message(
            Path::new("my-indexer"),
            PackageManager::Pnpm
        ));
    }

    #[test]
    fn next_steps_in_current_dir() {
        insta::assert_snapshot!(next_steps_message(Path::new("."), PackageManager::Npm));
    }

    #[test]
    fn next_steps_in_subdir_with_spaces() {
        insta::assert_snapshot!(next_steps_message(
            Path::new("my indexer"),
            PackageManager::Npm
        ));
    }

    #[test]
    fn next_steps_in_subdir_with_shell_metacharacters() {
        insta::assert_snapshot!(next_steps_message(
            Path::new("my-$HOME-`tmp`"),
            PackageManager::Npm
        ));
    }

    #[test]
    fn commands_follow_the_package_manager() {
        let text = "```bash\npnpm dev\n```\nRun `pnpm test -- -u`, `pnpm tsc --noEmit` and \
                    `pnpm install`, then plain pnpm codegen.\nNot `pnpm i -g fuels`.\n";
        let rendered = [
            PackageManager::Pnpm,
            PackageManager::Npm,
            PackageManager::Yarn,
            PackageManager::Bun,
        ]
        .map(|pm| pm.rewrite_commands(text));
        assert_eq!(
            rendered,
            [
                "```bash\npnpm dev\n```\nRun `pnpm test -- -u`, `pnpm tsc --noEmit` and \
                 `pnpm install`, then plain pnpm codegen.\nNot `pnpm i -g fuels`.\n",
                "```bash\nnpm run dev\n```\nRun `npm run test -- -u`, `npx tsc --noEmit` and \
                 `npm install`, then plain npm run codegen.\nNot `pnpm i -g fuels`.\n",
                "```bash\nyarn dev\n```\nRun `yarn test -- -u`, `yarn tsc --noEmit` and \
                 `yarn install`, then plain yarn codegen.\nNot `pnpm i -g fuels`.\n",
                "```bash\nbun run dev\n```\nRun `bun run test -- -u`, `bunx tsc --noEmit` and \
                 `bun install`, then plain bun run codegen.\nNot `pnpm i -g fuels`.\n",
            ]
            .map(String::from)
        );
    }

    #[test]
    fn next_steps_in_current_dir_alias() {
        insta::assert_snapshot!(next_steps_message(Path::new("./"), PackageManager::Npm));
    }

    #[test]
    fn agentic_prompt_without_api_token() {
        insta::assert_snapshot!(agentic_init_prompt(false));
    }

    #[test]
    fn agentic_prompt_with_api_token() {
        insta::assert_snapshot!(agentic_init_prompt(true));
    }
}
