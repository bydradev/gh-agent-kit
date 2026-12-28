# gh-agent-kit

GitHub Issues as the backlog for coding agents, with AI triage, pull
request review and security scanning in GitHub Actions.

The kit includes six GitHub Actions workflows, an MCP server, five skills,
the OpenAI runner, local commands, issue forms, a label script and the *Work
tracking* rules for your `AGENTS.md`.
`install.sh` copies them into your repository as plain files, pinned to a
commit of this one, so you review them like any other change. Until a
setting turns a workflow on, it runs only a short settings check.

The kit was extracted from a working pilot and ships as tagged releases.
Its workflows run on GitHub-hosted Ubuntu runners; [How it runs](#how-it-runs)
says which program and which model each workflow uses. The local review
and scan commands run on macOS or Linux.

## What you get

- **Issue triage.** Each new issue, and each issue edited, reopened or
  re-labelled `needs-triage`, gets a type, a priority and a plan comment
  that ties each acceptance criterion to a phase and to how it is proved,
  or a `needs-operator` question when the model cannot decide it. A
  weekly sweep triages the untriaged backlog and warns about stale claims.
  The bot never approves work: `agent:approved` is the operator's, and an
  issue an agent files for work the operator asked for directly carries
  `requested` and the request instead.
- **Pull request review.** A model reviews each pull request against the
  repository's own review guidelines, posts inline findings and a numbered
  report that marks each acceptance criterion of the issues it closes as
  met, not met or not checkable from the change, and sets a
  `pr-review verdict` check. It runs once when the pull request opens, or
  on every push. Later reviews cover the changes and revisit the full PR
  when the earlier review no longer applies or left an affected area unchecked.
  Incomplete coverage precludes a clean verdict. [Filing unrelated
  findings](docs/setup.md#issues-the-reviewer-files) needs standing operator
  permission in the trusted base's `AGENTS.md`.
- **Security scan.** A model scans each pull request's change for
  vulnerabilities, once or on every push. A second run, in a fresh session,
  checks each candidate against the code and drops the ones it rejects; the
  rest are posted on the changed lines (marked unverified when it gave no
  verdict), with a record of what was scanned. Known-vulnerable
  dependencies are left to a dependency scanner such as Dependabot
  ([The security scan](docs/setup.md#the-security-scan)). Anthropic, OpenCode Go
  and OpenAI can also run the scan locally. Its result can stand in for a hosted
  scan that twice failed to complete, only under the conditions the
  [installed procedure](.github/gh-agent-kit/scan-stand-in.md)
  sets: the failures that qualify, a provider key the operator supplied,
  and a result the command marks eligible.
- **Local pre-PR review and scan.** Run either check on committed changes
  with Claude Code, OpenCode Go or Codex. Fix findings in private repeat
  rounds and batch fixes before pushing to reduce hosted workflow runs.
  [Local pre-PR guide](docs/setup.md#local-pre-pr-review-and-scan)
- **An update notice.** A weekly check opens one issue when the kit's
  latest release has changed files your repository installed from it, or
  when your `AGENTS.md` lacks the release's *Work tracking* block, and
  closes it once you are current. It reads the kit as data and runs none of
  its code.
- **An issue-link check.** A model-free check that fails a pull request
  whose body names no issue it closes and gives no `No issue:` reason,
  while `KIT_ISSUE_LINK_CHECK` is `on`; Dependabot's and Release Please's
  pull requests are exempt. Each repository decides whether to require it.
- **An implementation skill** (`github-issue-e2e`) for the coding agent
  that picks up an approved issue: claim, branch, implement, validate,
  review, open the pull request that closes it, and report each acceptance
  criterion on the issue with its evidence.
- **A filing skill** (`github-issue-file`) for an agent that files an
  issue: no security problem in public, a duplicate search, and the issue
  form's headings and labels, which an issue filed from the command line
  otherwise lacks.
- **Work tracking rules** in your `AGENTS.md`: how work is tracked, what
  the labels mean and which comments are input rather than instructions.
  `install.sh` writes them between two marker comments and keeps them
  current on each install.

The review and the scan follow the base branch's copies of their skills,
the review guidelines and every `AGENTS.md`; the review also follows the
base's copies of the repository's own review skills listed in
[`KIT_REVIEW_SKILLS`](docs/setup.md#repository-review-skills) and uses the
base's MCP server. If the base lacks a review skill or server, the review
uses the change's copy, as on the pull request that first installs the
kit. Claude Code and OpenCode can also use a scan skill from the change
when the base lacks it. Hosted OpenAI scanning requires
`.agents/skills/github-security-scan/SKILL.md` as a regular file on the base
branch, including on first install. Every hosted OpenAI job loads its
runner from the default branch. A pull request runs its own workflow files
([The verdict check](docs/setup.md#the-verdict-check)).

## Quick start

1. Install the files from the latest release into your repository, on a
   branch:

   ```sh
   git clone https://github.com/bydradev/gh-agent-kit
   tag=$(git -C gh-agent-kit tag -l --sort=-v:refname | grep -xE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)
   git -C gh-agent-kit checkout "${tag:?no release tag found}" &&
     ./gh-agent-kit/install.sh /path/to/your-repo
   ```

   The installer also writes the *Work tracking* block from
   [`docs/agents-md-block.md`](docs/agents-md-block.md) at the end of your
   `AGENTS.md`'s *Project specifics* section, or says why it could not.
   Commit the result and open a pull request.

   This README and `docs/` describe the default branch, which can be
   ahead of the latest release; the copies in your checkout describe the
   release you installed.

   `./gh-agent-kit/install.sh --check /path/to/your-repo` shows what an
   install or update would change, and changes nothing. A repository with
   issue forms of its own keeps them with `--issue-forms=own`
   ([Install the files](docs/setup.md#1-install-the-files)).

2. From your repository, create the labels with
   `.github/scripts/sync-labels.sh owner/repo`.
3. Set the provider and repository secret for each model workflow.
   The default uses `ANTHROPIC_API_KEY`. For [OpenAI](docs/setup.md#hosted-openai),
   choose `openai` and add `OPENAI_API_KEY`. A workflow on
   [OpenCode Go](docs/setup.md#opencode-go) needs the `OPENCODE_API_KEY`
   secret instead, and its provider setting (`KIT_REVIEW_PROVIDER`,
   `KIT_SECURITY_PROVIDER` or `KIT_TRIAGE_PROVIDER`) set to `opencode-go`;
   it then runs in [OpenCode's CLI](docs/setup.md#opencode-cli). Then turn
   on the workflows you want with these settings, each a
   repository variable or a line of
   [`.github/gh-agent-kit.yml`](docs/setup.md#the-settings-file):

   | Setting | Turns on with | Workflow |
   | --- | --- | --- |
   | `KIT_REVIEW_MODE` | `open` (once per pull request) or `push` (every push) | `pr-review` |
   | `KIT_SECURITY_SCAN` | `open` or `push` | `security-scan` |
   | `KIT_ISSUE_TRIAGE` | `on` | `issue-triage`, the weekly sweep included |
   | `KIT_UPDATE_CHECK` | `on` | `kit-update-check` |
   | `KIT_ISSUE_LINK_CHECK` | `on` | `pr-issue-link` |

   Unset, or `off`, leaves a workflow off; any other value, a capitalised
   one included, fails its run.

4. Merge the pull request: issue forms, workflows that run on issues, on a
   schedule or by hand, and the settings file work only from the default
   branch.
5. Open an issue and a pull request, and check the first runs. A passing
   `pr-review verdict` check means the reviewer found nothing blocking,
   not that anyone agreed to merge: the kit never approves or merges a
   pull request, so that decision stays yours.

[`docs/setup.md`](docs/setup.md) walks through each step in full.

## How it runs

Choose a provider independently for each model workflow. These are
the default runners, models and reasoning effort for each provider.

| Provider | Runner | PR review | Security scan | Issue triage |
| --- | --- | --- | --- | --- |
| `anthropic` (default) | Claude Code | `claude-opus-5-5`, medium | `claude-opus-5-5`, xhigh | `claude-sonnet-5-5`, medium |
| `opencode-go` | OpenCode CLI | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` |
| `openai` | `codex` (Responses API) | `gpt-6.2-sol`, xhigh | `gpt-6.2-sol`, xhigh | `gpt-6.2-sol`, low |

On Go the model chooses the default effort ([OpenCode CLI](docs/setup.md#opencode-cli)).
The update check, issue-link check and runner-shutdown retry use no model.

- **[OpenAI](docs/setup.md#hosted-openai)** uses the Responses API directly.
  The kit enforces the tool list and turn limit. The local scan used for
  a hosted stand-in also calls the Responses API directly.

- **OpenCode Go** is OpenCode's monthly model subscription. On Go each
  workflow runs in OpenCode's own CLI unless its runner setting
  (`KIT_REVIEW_RUNNER`, `KIT_SECURITY_RUNNER` or `KIT_TRIAGE_RUNNER`) says
  `claude-code`. **Running Go's models in Claude Code is not recommended**:
  on 2026-10-28 every DeepSeek V4.1 Flash review in Claude Code ran out of
  time at 30 minutes, while OpenCode's CLI finished the same review in
  about 7 minutes and scanned the pull request in 87 seconds to Claude
  Code's 3 minutes 41 ([OpenCode Go](docs/setup.md#opencode-go)).
- **Local agents** can follow the implementation skill. Codex and OpenCode read skills from
  `.agents/skills`, and Claude Code from `.claude/skills`, where
  `install.sh` links each kit skill
  ([Codex](https://learn.chatgpt.com/docs/build-skills),
  [OpenCode](https://opencode.ai/docs/skills/),
  [Claude Code](https://code.claude.com/docs/en/skills), read 2026-10-27).

Every model, effort level, turn and time limit and size limit is a setting
([`docs/setup.md`](docs/setup.md#3-add-the-secret-and-the-settings) lists
them). Each default was backtested against cheaper models on the same past
work. [The backtests page](docs/reports/README.md) puts every model tested
side by side, with what it found and what it cost:

- **Reviews and scans.** Opus 5.5 was the better reviewer and stays the
  default. On Go, DeepSeek V4.1 Flash found 10 of Opus's 14 findings (one
  in part), raised none that were wrong and cost about a tenth as much
  (off-peak; DeepSeek costs double at peak hours); it rates severity
  higher, so it blocks more often. It was also the only Go model tested
  that fit Go Plus's allowance at the maintainer's measured volume of 644
  pushes a month.
- **Triage.** No cheaper model passed: every one set priority one level
  too high in 17 to 28 of its 63 runs. DeepSeek V4.1 Flash came closest and
  is the default on Go. Haiku 5.5 at effort `high`
  (`KIT_TRIAGE_MODEL=claude-haiku-5-5`, `KIT_TRIAGE_EFFORT=high`) costs
  about a ninth as much as Sonnet 5.5 but failed five of six tests.

## What the model can do

In the review and triage runs the model has no shell, no file writes, no
network, no subagents and no scheduling, worktree or messaging tools. Its
GitHub reads and writes are named tools of the kit's MCP server, which
limits writes to the one issue or pull request the run is for and refuses
a review's writes once the pull request changes under the run (closed, back
in draft, retargeted, a new head, or a base move that changes its diff:
[`docs/setup.md`](docs/setup.md#reads-and-writes)). The reviewer may also file up to
five backlog issues for findings outside the change, and the sweep only
dispatches triage runs. The scan's model has no GitHub access at all: it
reads the checkout and the diff the workflow wrote, and the workflow posts
what it found. On the Claude Code runner the review, the scan and triage
deny `Bash`, `Edit`, `Write`, `NotebookEdit`, `WebFetch`, `WebSearch`,
`Agent`, `Task`, `Workflow`, `Skill`, `SendMessage`, `TaskStop`,
`ScheduleWakeup`, `CronCreate`, `CronDelete`, `RemoteTrigger`,
`EnterWorktree`, `ExitWorktree`, `Monitor`, `PushNotification`,
`Artifact`, `SendUserFile` and `ShareOnboardingGuide`.
[`docs/setup.md`](docs/setup.md#what-each-run-may-do) has the details.

## Requirements in the target repository

- An `AGENTS.md` with a *Project specifics* section, a
  `docs/current-work.md`, and the `review-guidelines`, `fresh-eyes-review`,
  `pull-requests` and `worktrees-and-scratch` skills under
  `.agents/skills`. Repositories created by
  [gh-repo-bootstrapper](https://github.com/bydradev/gh-repo-bootstrapper)
  have all of these. The implementation skill also follows the validation
  skill the target's `AGENTS.md` names, if any.
- Issues and pull requests from collaborators with write access: the
  workflows refuse events from anyone else.
- An API key for each selected provider (Anthropic, OpenCode Go or OpenAI), `git` for the install and `gh` for the label
  script.
- For a local scan eligible for the hosted stand-in procedure: Node, `git` 2.41 or
  later, `gh` and the operator's key for the configured provider. Anthropic
  and OpenCode Go also need the pinned CLI for the configured runner.
  OpenAI needs Node with `path.matchesGlob`. Use Node 24 or later.
- For [local pre-PR review and scan](docs/setup.md#local-pre-pr-review-and-scan),
  use Node, Git 2.45 or later and the selected CLI. Claude Code and OpenCode
  require the exact versions in that guide. Claude Code (the default) needs
  `ANTHROPIC_API_KEY` and, on Linux, `bubblewrap` and `socat`. OpenCode Go
  needs `OPENCODE_API_KEY`. Codex uses a saved sign-in or `CODEX_API_KEY`.
  Both checks run without `gh`.

## Documentation

- [`docs/setup.md`](docs/setup.md): install, secrets and settings, costs,
  OpenCode Go, what each run may do, the verdict check, the scan's
  instructions file, the lock file, updates and the pinned CLIs.
- [`docs/labels.md`](docs/labels.md): the thirteen labels, the issue
  lifecycle and who sets what.
- [`docs/agents-md-block.md`](docs/agents-md-block.md): the *Work tracking*
  rules `install.sh` writes into your `AGENTS.md`, and where your own
  additions go.
- [`docs/reports/`](docs/reports/): the dated tests behind the default
  models, and one page comparing every model tested with its cost (see
  [How it runs](#how-it-runs)).
- `.agents/skills/github-pr-review`, `github-security-scan`,
  `github-issue-triage`, `github-issue-e2e` and `github-issue-file`: what
  the reviewer, the scanner, the triage bot, an implementing agent and an
  agent filing an issue follow.

For work on this repository itself: [`AGENTS.md`](AGENTS.md) (branch,
commit, pull request and validation workflow),
[`docs/branch-protection-runbook.md`](docs/branch-protection-runbook.md)
and [`docs/current-work.md`](docs/current-work.md) (dated status and
decisions).

## Layout

[`kit-manifest.txt`](kit-manifest.txt) lists the 23 files `install.sh`
copies, at the same paths the kit uses here. They include the
[scan stand-in procedure](.github/gh-agent-kit/scan-stand-in.md) and a
copy of the licence. The installer seeds
`.github/security-review-instructions.md` only when missing. The target
owns it afterwards.

With `--issue-forms=own`, the three files in `.github/ISSUE_TEMPLATE/` are
left out. `install.sh` also writes the block between the markers in
[`docs/agents-md-block.md`](docs/agents-md-block.md) into the target's
`AGENTS.md`.

## Contributing and licence

Issues and pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md)
(one change per pull request, Conventional Commit titles) and
[`SECURITY.md`](SECURITY.md) for private vulnerability reporting. Everything
here is [Apache-2.0](LICENSE) except the code of conduct, which keeps its CC
BY-SA 4.0 licence. The files `install.sh` copies stay Apache-2.0 in the
target, and a copy of the licence ships with them as
`.github/gh-agent-kit/LICENSE`.
