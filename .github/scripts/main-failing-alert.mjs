// Tells Discord which jobs and tests failed in the current push run.
// Reads GH_TOKEN, DISCORD_WEBHOOK_URL and the variables GitHub Actions sets.

import { readFileSync } from "node:fs";
import { postJson, requireEnv, truncateDiscordDescription } from "./release-announce.mjs";

const maxTestsPerJob = 5;

const repositoryPath = requireEnv("GITHUB_REPOSITORY");
const runId = requireEnv("GITHUB_RUN_ID");
const runUrl = `${requireEnv("GITHUB_SERVER_URL")}/${repositoryPath}/actions/runs/${runId}`;

const getFromGitHub = async (path) => {
  const response = await fetch(`${requireEnv("GITHUB_API_URL")}/repos/${repositoryPath}/${path}`, {
    headers: { Authorization: `Bearer ${requireEnv("GH_TOKEN")}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
};

// Vitest reports each failed test as an annotation titled
// "file > describe > test". Other tools' failures have no title.
const getFailedTests = async (job) => {
  try {
    const annotations = await getFromGitHub(`check-runs/${job.id}/annotations?per_page=100`);
    const lines = annotations
      .filter(({ annotation_level, title }) => annotation_level === "failure" && title)
      .map(({ title, message }) => {
        const fileAndTest = title.replace(/ > .* > /, " > ");
        return `  - ${fileAndTest}: ${message.split("\n")[0].slice(0, 200)}`;
      });
    // A lint reports the same title and message for every line it flags.
    return [...new Set(lines)];
  } catch (error) {
    // The alert is worth sending without test names.
    console.warn(`::warning::No test names for ${job.name}: ${error.message}`);
    return [];
  }
};

const describeJob = async (job) => {
  const link = `- [${job.name}](${job.html_url})`;
  const tests = await getFailedTests(job);
  if (tests.length === 0) {
    const failedStep = job.steps.find(({ conclusion }) => conclusion === "failure");
    return `${link}: ${failedStep?.name ?? job.conclusion}`;
  }
  const hidden = tests.length - maxTestsPerJob;
  return [
    link,
    ...tests.slice(0, maxTestsPerJob),
    ...(hidden > 0 ? [`  - and ${hidden} more`] : []),
  ].join("\n");
};

const { head_commit: commit } = JSON.parse(readFileSync(requireEnv("GITHUB_EVENT_PATH"), "utf8"));
const { jobs } = await getFromGitHub(`actions/runs/${runId}/jobs?per_page=100`);
const failedJobs = jobs.filter(
  ({ name, conclusion }) =>
    ["failure", "cancelled", "timed_out"].includes(conclusion) && name !== "Merge gate",
);
const commitLine = `[${commit.id.slice(0, 7)}](${commit.url}) by ${commit.author.name}`;
const description = [...(await Promise.all(failedJobs.map(describeJob))), "", commitLine].join("\n");

// Without `wait`, Discord answers OK even for a message it then drops.
await postJson(`${requireEnv("DISCORD_WEBHOOK_URL")}?wait=true`, {
  username: "GitHub Actions",
  embeds: [
    {
      title: `main is failing: ${commit.message.split("\n")[0]}`.slice(0, 256),
      url: runUrl,
      color: 0xed4245,
      description: truncateDiscordDescription(description, runUrl),
    },
  ],
});
