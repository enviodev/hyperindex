use super::env_template;
use crate::cli_args::init_config::PackageManager;

/// `.github/workflows/test.yaml`, set up for the project's package manager.
pub(crate) fn render_test_workflow(pm: PackageManager) -> String {
    let setup = match pm {
        PackageManager::Pnpm => "      # Set up pnpm package manager
      # Update the version below if you need a different pnpm version
      - name: Setup pnpm
        uses: pnpm/action-setup@v4
        with:
          version: 10

      # Set up Node.js with caching for faster installs
      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: 'pnpm'
"
        .to_string(),
        PackageManager::Npm | PackageManager::Yarn => format!(
            "      # Set up Node.js with caching for faster installs
      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: '{}'
",
            pm.cmd()
        ),
        PackageManager::Bun => "      # Set up Node.js, which runs the indexer and its tests
      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 24

      # Set up Bun, which installs dependencies and runs the scripts
      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
"
        .to_string(),
    };
    format!(
        "# GitHub Actions workflow for testing your Envio indexer
#
# This workflow runs your indexer tests on every push to main and on pull requests.
# It ensures your indexer code compiles correctly and all tests pass before merging.
#
# It runs the \"codegen\" and \"test\" scripts from package.json.
#
# Required: ENVIO_API_TOKEN
# Envio indexers use HyperSync as the default data source, which requires an Envio API token.
# Add ENVIO_API_TOKEN to your repository secrets before running this workflow.
# To add the secret: Repository Settings > Secrets and variables > Actions > New repository secret
# Get your token at: https://envio.dev

name: Test

on:
  # Run tests when code is pushed to main branch
  push:
    branches:
      - main
  # Run tests on all pull requests
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest

    steps:
      # Check out your repository code
      - name: Checkout code
        uses: actions/checkout@v4

{setup}
      # Install project dependencies
      - name: Install dependencies
        run: {install}

      # Generate indexer types
      # This step is required before running tests
      - name: Run codegen
        run: {codegen}
        env:
          ENVIO_API_TOKEN: ${{{{ secrets.ENVIO_API_TOKEN }}}}

      # Run your indexer tests using Vitest
      - name: Run tests
        run: {test}
        env:
          ENVIO_API_TOKEN: ${{{{ secrets.ENVIO_API_TOKEN }}}}
",
        install = pm.install_command(),
        codegen = pm.run_script_command("codegen"),
        test = pm.run_script_command("test"),
    )
}

pub(crate) struct InitTemplates {
    project_name: String,
    envio_version: String,
    envio_api_token: Option<String>,
    extra_dependencies: Vec<(String, String)>,
}

impl InitTemplates {
    pub(crate) fn new(
        project_name: String,
        envio_version: String,
        envio_api_token: Option<String>,
        extra_dependencies: Vec<(String, String)>,
    ) -> Self {
        InitTemplates {
            project_name,
            envio_version,
            envio_api_token,
            extra_dependencies,
        }
    }

    pub(crate) fn render_env(&self) -> String {
        env_template::render(self.envio_api_token.as_deref())
    }

    pub(crate) fn render_package_json(&self) -> String {
        let mut out = String::new();
        out.push_str("{\n");
        out.push_str(&format!("  \"name\": \"{}\",\n", self.project_name));
        out.push_str("  \"version\": \"0.1.0\",\n");
        out.push_str("  \"type\": \"module\",\n");
        out.push_str("  \"scripts\": {\n");
        out.push_str("    \"codegen\": \"envio codegen\",\n");
        out.push_str("    \"dev\": \"envio dev\",\n");
        out.push_str("    \"start\": \"envio start\",\n");
        out.push_str("    \"test\": \"vitest run --test-timeout=20000\"\n");
        out.push_str("  },\n");
        out.push_str("  \"devDependencies\": {\n");
        out.push_str("    \"@types/node\": \"24.12.2\",\n");
        out.push_str("    \"typescript\": \"6.0.3\",\n");
        out.push_str("    \"vitest\": \"4.1.12\"\n");
        out.push_str("  },\n");
        out.push_str("  \"dependencies\": {\n");
        out.push_str(&format!("    \"envio\": \"{}\"", self.envio_version));
        for (name, version) in &self.extra_dependencies {
            out.push_str(&format!(",\n    \"{name}\": \"{version}\""));
        }
        out.push_str("\n  },\n");
        out.push_str("  \"engines\": {\n");
        out.push_str("    \"node\": \">=22.15.0\"\n");
        out.push_str("  }\n");
        out.push_str("}\n");
        out
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn template(ver: &str, deps: Vec<(String, String)>) -> InitTemplates {
        InitTemplates::new("my-project".to_string(), ver.to_string(), None, deps)
    }

    #[test]
    fn test_workflow_for_each_package_manager() {
        use crate::cli_args::init_config::PackageManager;
        for pm in [
            PackageManager::Pnpm,
            PackageManager::Npm,
            PackageManager::Yarn,
            PackageManager::Bun,
        ] {
            insta::assert_snapshot!(format!("test_workflow_{pm}"), render_test_workflow(pm));
        }
    }

    #[test]
    fn typescript_package_json_no_extra_deps() {
        insta::assert_snapshot!(template("latest", vec![]).render_package_json());
    }

    #[test]
    fn package_json_with_extra_deps() {
        insta::assert_snapshot!(
            template(
                "1.2.3",
                vec![
                    ("viem".to_string(), "2.54.0".to_string()),
                    ("foo".to_string(), "1.0.0".to_string())
                ]
            )
            .render_package_json()
        );
    }
}
