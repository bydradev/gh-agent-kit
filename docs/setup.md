# Setting up the kit in a repository

The kit is a set of files copied into a repository, pinned to a commit of
this one. Nothing runs from this repository at your repository's run time:
every workflow, script and skill is in your tree, reviewed like any other
change.

Setting up takes five steps:

1. [Install the files](#1-install-the-files)
2. [Create the labels](#2-create-the-labels)
3. [Add the secret and the settings](#3-add-the-secret-and-the-settings)
4. [Merge the install pull request](#4-merge-the-install-pull-request)
5. [Check the first runs](#5-check-the-first-runs)

See also [Hosted OpenAI](#hosted-openai), [Local pre-PR review and scan](#local-pre-pr-review-and-scan),
[Costs](#costs), [OpenCode Go](#opencode-go),
[What each run may do](#what-each-run-may-do), [The verdict
check](#the-verdict-check), [The scan's instructions
file](#the-scans-instructions-file), [The lock file](#the-lock-file),
[Updates](#updates) and [The pinned CLI](#the-pinned-cli) (and
OpenCode's, for triage).

## 1. Install the files

From a clone of this repository, checked out at the latest release
(`git checkout vX.Y.Z`, as [Updates](#updates) does for an update):

```sh
./install.sh /path/to/your-repo
```

The script copies the files in `kit-manifest.txt` into the target, adds a
`.claude/skills/<name>` symlink to `.agents/skills/<name>` for each skill,
so Claude Code finds the skills other agents read from `.agents/skills`,
writes the *Work tracking* block into the target's `AGENTS.md` (below), and
writes `.github/gh-agent-kit.lock` with this repository's commit. It creates
`.claude/skills` when the target has none, but links nothing through a
symlinked `.claude` or `.claude/skills` or when either is a file, and
nothing over a name the target already uses: a symlink or file the target
put there stays, and only the kit's own symlink is removed when a skill is
dropped. Run it again from a clone checked out at a newer release to update
([Updates](#updates)). The installer updates the kit's files and prints
the diff. An existing [local pre-PR launcher](#local-pre-pr-review-and-scan)
must match the kit's copy. Commit the result on a branch and open a pull
request, as you would for any change.

To see whether a target is behind without changing it:

```sh
./install.sh --check /path/to/your-repo
```

It prints what an install would do, with the same words, and writes
nothing: it exits 0 when the target is current, 1 when an install would
change something (a file, a skill link, a removal, the *Work tracking*
block or the lock) and 2 when an install would be refused. A script that
lost its executable bit counts as a change, and an install reports it as
`updated ... (made executable)`.

The installed files are Apache-2.0. A copy of the licence is one of them,
`.github/gh-agent-kit/LICENSE`, so a target that redistributes the files
gives its recipients the copy the licence's section 4 asks for without
further work; the lock's `source` names this repository.

The Bug and Task forms point to your repository’s `SECURITY.md`.
Document a private channel there on the default branch. In a private repository,
direct collaborators to contact the owner privately. For a public repository,
verify [GitHub private reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)
is enabled before relying on it (checked 2026-12-14). Revisit the policy
when visibility changes. The installer leaves it alone. If the channel
is unclear, ask privately without sharing details.

A repository with issue forms of its own can keep them:

```sh
./install.sh --issue-forms=own /path/to/your-repo
```

The kit's Bug and Task forms and its `config.yml` are then not copied, and
no install replaces or removes a file in `.github/ISSUE_TEMPLATE/`, one an
earlier install copied included. The lock records the choice
([The lock file](#the-lock-file)), so later installs and `--check` keep it
without the option, and the update check leaves the kit's forms out;
`--issue-forms=kit` installs them again, over any files of the same names.
An installer from a release without the option ignores the choice and
writes the kit's forms, so update such a target from a release that has
it.

When triage is enabled, eligible new issues enter triage even if the form
omits `needs-triage`. Agents filing by CLI or API always include it.
`github-issue-file` uses your form's headings and labels. Map kit fields
in `AGENTS.md` after the *Work tracking* block. For example, a bug's
*Expected* under *What happened?* can serve as *What should happen*.
A feature's *Proposed behaviour* can hold *Acceptance criteria*.
Use the closest existing field for other details, such as links under
*Additional context* when there is no *References* field.

### The Work tracking block

The install writes the block in
[`docs/agents-md-block.md`](agents-md-block.md) into the target's
`AGENTS.md`, between its two marker comments, so agents working in the
repository know the rules the labels encode. The first install puts it at
the end of the *Project specifics* section; every install after that
replaces what is between the markers and nothing else. Keep the
repository's own additions in a subsection of their own after the end
marker.

A single ordered marker pair suffices for replacement, even if *Project
specifics* moved or is missing. For first insertion the installer requires
exactly one `## Project specifics` heading, a closed final fence in that
section and no unmarked `### Work tracking` heading. The section ends at
the next level-one or level-two heading. Move any local rules under their
own subsection and delete the hand-pasted heading and old rules first.

Headings and markers in fenced code do not count. The installer preserves
other bytes, mode and a missing final newline. A missing or symlinked
`AGENTS.md`, malformed markers or failed insertion checks skip the block
with a diagnostic. The rest still installs. Both `--check` and the weekly
update check report a missing or changed block ([Updates](#updates)).

The installed rules require an issue before implementation, including docs
and chores, unless the operator explicitly waives it for the named change.
For the request, approval and claim paths see [Labels](labels.md). The
operator also controls filing unrelated discoveries. These rules govern
implementers. Automated reviewers have a separate, limited
[backlog tool](#issues-the-reviewer-files).

### Maintaining an installation

Read this section at the installed commit (`ref` in
`.github/gh-agent-kit.lock`). The default branch may describe a later kit.
Run `install.sh` only at the operator's request.

- **File ownership.** Change this block and kit-owned workflows, MCP server,
  skills, stand-in procedure, local review and scan commands, OpenAI runner
  and label script upstream in gh-agent-kit, including issue forms when
  `issue_forms` is `kit`. The [lock file](#the-lock-file) records the installed commit.
  Each repository owns its [security review instructions](#the-scans-instructions-file).
- **Workflow pins.** Merge Dependabot bumps through the normal PR process.
  The next [kit update](#updates) restores the release's pins.
- **Update evidence.** In the initial body of each kit update PR, include
  enough for offline review. Give the old ref, release tag and full commit,
  a release summary and all changed upstream paths. Compare changed installed
  files with the tag by Git blob IDs and modes. Explain lock and managed
  block changes, ownership exceptions and local differences. Report the
  post-update `install.sh --check` result.
- **Settings and labels.** Put `KIT_*` settings in repository variables or
  [`.github/gh-agent-kit.yml`](#the-settings-file). Store secrets in Actions secrets.
  List the repository's own review skills in
  [`KIT_REVIEW_SKILLS`](#repository-review-skills) so the review reads them
  from the base branch.
  After adding a label to the `github-issue-triage` table, run
  [the label sync script](#2-create-the-labels).
- **Review reruns.** Follow `github-issue-e2e` for the kit's own reviewers.
  In a repository with Codex reviews enabled, comment `@codex review` for code
  review or `@codex security review` for security review when available.

## 2. Create the labels

From your repository:

```sh
.github/scripts/sync-labels.sh owner/repo
```

Creates or updates the thirteen labels in [`labels.md`](labels.md). Safe to
re-run.

A repository that synced the labels from a release before this one may
still have `ready`, `blocked` and `docs`, which the kit no longer uses. The
script lists them and leaves them alone; when you update the kit, run it
once with `--migrate`:

```sh
.github/scripts/sync-labels.sh --migrate owner/repo
```

It takes the three labels off every issue and pull request, open or
closed, and then deletes them. On the way, `docs` becomes `chore` where the
issue has no type label yet, `blocked` becomes `needs-operator` on open
issues only, and `ready` gets no replacement (an approved issue keeps
`agent:approved`, which alone approves now).

## 3. Add the secret and the settings

A setting is a repository variable or a line of
[`.github/gh-agent-kit.yml`](#the-settings-file) (*Settings*, *Secrets and
variables*, *Actions* holds the variables and the secrets). Secrets stay
secrets: the file holds settings only.

| Name | Kind | Value | Effect |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | Secret | An Anthropic Console API key | Required for enabled workflows using the default `anthropic` provider |
| `OPENAI_API_KEY` | Secret | An OpenAI API key | Required for enabled workflows using [`openai`](#hosted-openai) |
| `KIT_REVIEW_MODE` | Setting | `push`, `open`, `off` or unset | `push`: review every push; `open`: review once when a pull request opens or leaves draft; `off` or unset: off |
| `KIT_SECURITY_SCAN` | Setting | `push`, `open`, `off` or unset | Same modes for the security scan |
| `KIT_ISSUE_TRIAGE` | Setting | `on`, `off` or unset | `on`: triage issues and run the weekly sweep; `off` or unset: off |
| `KIT_UPDATE_CHECK` | Setting | `on`, `off` or unset | `on`: the weekly update check ([Updates](#updates)); `off` or unset: off |
| `KIT_ISSUE_LINK_CHECK` | Setting | `on`, `off` or unset | `on`: fail a pull request whose body names no issue it closes and gives no `No issue:` reason ([The issue-link check](#the-issue-link-check)); `off` or unset: off |
| `OPENCODE_API_KEY` | Secret, optional | An OpenCode API key from a workspace with a Go subscription | Needed only with `KIT_REVIEW_PROVIDER`, `KIT_SECURITY_PROVIDER` or `KIT_TRIAGE_PROVIDER` set to `opencode-go`; that run fails before the model starts without it, naming the missing secret. It never stands in for `ANTHROPIC_API_KEY` while the provider is `anthropic` |
| `PRIVATE_REPO_NAMES` | Secret, optional | Names for a target checker that filters repository references | Passed to the repository's [public-content check](#public-repository-content) if set |

The workflows' models, effort, budgets and size limits are settings too,
so a repository tunes cost without editing the kit's files. Each is
optional; unset means the default. A value outside its range, a switch's
included, fails the run with an error naming the setting, its allowed
values and where the value came from (the variable, or the file's line)
instead of running with something else, so a misspelt switch cannot leave
its workflow off unnoticed. Values are matched exactly: `Push` fails too.
(The early-skip comparison in a job's `if:` is GitHub's, which ignores
case: an `OFF` switch skips the workflow rather than failing.)

| Setting | Default | Range | Effect |
| --- | --- | --- | --- |
| `KIT_REVIEW_PROVIDER` | `anthropic` | `anthropic`, `opencode-go`, `openai` | Provider for review |
| `KIT_REVIEW_RUNNER` | Follows provider | `claude-code`, `opencode`, `codex` | See [valid combinations](#keys-providers-and-runners) |
| `KIT_REVIEW_MODEL` | `claude-opus-5-6` on Anthropic, `deepseek-v4.1-flash` on Go, `gpt-6.2-sol` on OpenAI | A `claude-` model, Go model ID or [OpenAI model ID](#hosted-openai) respectively | Model for review |
| `KIT_REVIEW_EFFORT` | `medium` on the default Anthropic model, `high` on Go, `high` on OpenAI | `low`, `medium`, `high`, `xhigh` or `max` | Choose a supported level for the model. OpenCode checks the model's variants. |
| `KIT_REVIEW_MAX_TURNS` | `80` | 17 to 500 on OpenAI, 1 to 500 on Anthropic and OpenCode Go | The reviewer's turn limit. |
| `KIT_REVIEW_TIMEOUT_MINUTES` | `30` | 1 to 360 | The review job's time limit (GitHub-hosted jobs stop at 6 hours); set as a repository variable, it lets the review job read the settings itself, without the settings job |
| `KIT_REVIEW_MAX_FILES` | `300` | 1 to 300 | A larger pull request is refused, not reviewed |
| `KIT_REVIEW_MAX_LINES` | `20000` | 1 to 20,000 | The same for changed lines |
| `KIT_REVIEW_SKILLS` | unset (none) | skill names joined by commas, with no spaces, such as `acme-code-review,acme-api-rules` | The repository's own review skills, each a directory under `.agents/skills/`, which the review reads from the base branch ([Repository review skills](#repository-review-skills)) |
| `KIT_SECURITY_PROVIDER` | `anthropic` | `anthropic`, `opencode-go`, `openai` | Provider for scan and verification |
| `KIT_SECURITY_RUNNER` | Follows provider | `claude-code`, `opencode`, `codex` | See [valid combinations](#keys-providers-and-runners) |
| `KIT_SECURITY_MODEL` | `claude-opus-5-6` on Anthropic, `deepseek-v4.1-flash` on Go, `gpt-6.2-sol` on OpenAI | A `claude-` model, Go model ID or [OpenAI model ID](#hosted-openai) respectively | Model for scan and verification |
| `KIT_SECURITY_EFFORT` | `xhigh` on Anthropic, `max` on Go, `xhigh` on OpenAI | `low`, `medium`, `high`, `xhigh` or `max` | Choose a supported level for the model. OpenCode checks the model's variants. |
| `KIT_SECURITY_MAX_TURNS` | `80` | 4 to 500 on OpenAI, 1 to 500 on Anthropic and OpenCode Go | The turn limit for each scan and verification run. |
| `KIT_SECURITY_TIMEOUT_MINUTES` | `30` | 1 to 360 | The scan job's time limit, both runs included; a scan that reaches it fails the run; set as a repository variable, it lets the scan job read the settings itself, without the settings job |
| `KIT_SECURITY_STALL_MINUTES` | `10`, clamped to the job limit | 1 to the scan job limit in minutes | Restarts a stalled hosted scan or verification pass once if time allows |
| `KIT_SECURITY_MAX_FILES` | `300` | 1 to 300 | A larger pull request is refused, not scanned |
| `KIT_SECURITY_MAX_LINES` | `20000` | 1 to 20,000 | The same for changed lines |
| `KIT_TRIAGE_PROVIDER` | `anthropic` | `anthropic`, `opencode-go`, `openai` | Provider for individual triage runs |
| `KIT_TRIAGE_RUNNER` | Follows provider | `claude-code`, `opencode`, `codex` | See [valid combinations](#keys-providers-and-runners) |
| `KIT_TRIAGE_MODEL` | `claude-sonnet-5-6` on Anthropic, `deepseek-v4.1-flash` on Go, `gpt-6.2-sol` on OpenAI | A `claude-` model, Go model ID or [OpenAI model ID](#hosted-openai) respectively | Model for individual triage runs |
| `KIT_TRIAGE_EFFORT` | `high` on the default Anthropic model, `high` on Go, `medium` on OpenAI | `low`, `medium`, `high`, `xhigh` or `max` | Choose a supported level for the model. OpenCode checks the model's variants. |
| `KIT_TRIAGE_MAX_TURNS` | `40` | 10 to 500 on OpenAI, 1 to 500 on Anthropic and OpenCode Go | The triage turn limit |
| `KIT_TRIAGE_TIMEOUT_MINUTES` | `15` | 1 to 360 | The triage job's time limit; set as a repository variable, it lets the triage job read the settings itself, without the settings job |

For hosted review and triage, a different Claude model uses its CLI
default unless you also set effort. The Anthropic security scan defaults
to `xhigh` even with a different model. Go's defaults above apply to
DeepSeek V4.1 Flash with OpenCode. With a different Go model or the
Claude Code runner on Go, omitting effort lets the runner or model
choose its default.

The size limits can only be lowered. The workflows check the change
against the pull request's own file and line counts, which stop being exact
past GitHub's diff limits (300 files, 20,000 lines), so a larger change
could be read in part.

### Upgrading model defaults

Explicit model and effort settings carry forward. To keep the previous
hosted defaults, set the relevant overrides in your repository variables
or settings file.

- **Anthropic** uses `KIT_REVIEW_MODEL=claude-opus-5-5`,
  `KIT_SECURITY_MODEL=claude-opus-5-5` and
  `KIT_TRIAGE_MODEL=claude-sonnet-5-5`. Set `KIT_REVIEW_EFFORT=medium`,
  `KIT_SECURITY_EFFORT=xhigh` and `KIT_TRIAGE_EFFORT=medium` to pin the
  previous efforts.
- **OpenCode Go** uses the same model. Set `KIT_SECURITY_EFFORT=high`
  to keep DeepSeek V4.1 Flash's previous effective scan effort with
  OpenCode.
- **OpenAI** uses the same model. Set `KIT_REVIEW_EFFORT=xhigh` and
  `KIT_TRIAGE_EFFORT=low` to keep the previous efforts.

For private runs and existing reports, see the
[local model and effort options](#local-pre-pr-review-and-scan).

### Keys, providers and runners

Choose a provider separately for each enabled workflow. Leave its runner
unset to use the default below. Adding a secret alone never selects a
provider. An incompatible runner or missing selected secret fails the run.

| Provider | Required Actions secret | Default runner | Other supported runner |
| --- | --- | --- | --- |
| `anthropic` (default) | `ANTHROPIC_API_KEY` | `claude-code` | None |
| `opencode-go` | `OPENCODE_API_KEY` | [`opencode`](#opencode-cli) | `claude-code` on Go's Anthropic endpoint, [with limitations](#opencode-go) and a warning |
| `openai` | `OPENAI_API_KEY` | `codex` (OpenAI Responses API) | None |

Create the Anthropic key in the Anthropic Console under the organisation
whose credit should pay for the runs, with one key per repository, so
spend shows per repository and a leaked key revokes one place.

Opus 5.6 requires 30-day data retention unless your organisation
qualifies to use it with zero data retention. [Anthropic model-specific
retention requirements, read 2026-12-28](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements).

### Hosted OpenAI

Install the kit update on the default branch before enabling OpenAI.
The OpenAI scanner also requires a regular
`.agents/skills/github-security-scan/SKILL.md` on the PR base branch.
Add `OPENAI_API_KEY` as an Actions secret. Set only the workflows you
want to move. For example, for a repository that already runs all three
workflows, the following settings select OpenAI for review and scan,
and keep triage on OpenCode Go.

```yaml
KIT_REVIEW_PROVIDER: openai
KIT_REVIEW_RUNNER: codex
KIT_REVIEW_MODEL: gpt-6.2-sol
KIT_REVIEW_EFFORT: high
KIT_SECURITY_PROVIDER: openai
KIT_SECURITY_EFFORT: xhigh
KIT_TRIAGE_PROVIDER: opencode-go
```

Existing repository variables override the file. Clear old runner, model
and effort overrides or choose compatible replacements when switching.
To use OpenAI for triage too, set `KIT_TRIAGE_PROVIDER` to `openai`.
Its default effort is `medium`. Each workflow keeps its own enable switch,
turn limit and job timeout. To switch back, restore its prior settings.

The hosted `codex` runner calls the OpenAI Responses API directly.
It does not install the Codex CLI or use a local sign-in. Choose a model
your project can access that supports reasoning effort, function calls
and, for scanning, structured output. Model IDs are at most 100 lowercase
letters and digits with single internal dots, hyphens or underscores.
The kit checks the ID syntax and accepts the five hosted effort levels above.
OpenAI's [deployment checklist](https://developers.openai.com/api/docs/guides/deployment-checklist)
(checked 2026-12-28) lists those levels for [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
on the Responses API. Availability depends on the model and project.
A rejected selection fails without changing models. For
recognized model, effort or capability errors, the runner identifies the
setting to check without printing the API error text. Each turn allows a
single tool request, except the last turn, which can only answer. The
17-turn review floor covers one skill read, three base instruction reads,
nine PR and commit reads, two reads for one linked issue and its comments,
posting the report, and answering. The same review with no linked issue
can finish in 15 turns. More linked issues, pages of comments or source
reads can require more turns.
Scan and verification use at least four turns so verification can read the
file list, diff and candidates, then answer. An unlabelled, plan-ready
issue can finish triage in nine turns by reading the skill, issue,
comments and repository instructions, adding type, priority and `triaged`
labels, posting the plan and answering. The ten-turn settings floor leaves
room to also remove `needs-triage` when it is already applied, so the next
sweep does not queue the issue again because that label was left behind.
Inspecting affected code, reading linked issues or paging
through longer results can require more turns. Keep the default budgets
of 80 for review and 40 for triage.
The runner accepts up to 8 MiB per text file,
16 MiB per API request and 2 MiB per API response. A scan that cannot read
all its inputs within those limits fails.

Each job loads the runner from a single commit of the default branch. It runs outside
the checkout and sends prompts and requested material to OpenAI. This
can include source, diffs, guidance and issue or PR text. Obtain the
operator's approval for the repository, data and purpose first.
The runner sets `store: false` and carries the conversation between calls
in memory. Only the model step receives the OpenAI key. The kit checks
tool requests and gives review and triage only their existing GitHub
tools through the MCP server. The scanner has no GitHub tools. Verification
starts a new conversation. A local Codex report is never a hosted receipt.

OpenAI references checked on 2026-12-27 include
[function calling](https://developers.openai.com/api/docs/guides/function-calling),
[reasoning](https://developers.openai.com/api/docs/guides/reasoning) and
[structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs).

### The settings file

`.github/gh-agent-kit.yml` holds settings as lines of `NAME: value`, with
the names above, so a repository's settings are committed and reviewed like
its code instead of set by hand on each repository:

```yaml
# The kit's settings; a repository variable of the same name wins.
KIT_REVIEW_MODE: open
KIT_SECURITY_SCAN: open
KIT_ISSUE_TRIAGE: on
KIT_REVIEW_MAX_TURNS: 120
```

- **A variable wins.** Setting by setting, a repository variable overrides
  the file, so a variable still changes a setting at once, without a pull
  request (`KIT_REVIEW_MODE` set to `off`, say). Each run's settings job
  logs every value and where it came from. When moving from variables to
  the file, delete each variable the file now sets.
- **Read from the default branch.** The workflows read the file on the
  repository's default branch, never a pull request's head, so a pull
  request cannot change its own settings through the file; a change to
  the file applies once it merges, as a change to a variable applies once
  saved. (A pull request from a branch of this repository still runs its
  own copy of the workflows, as [The verdict check](#the-verdict-check) says.)
- **Read strictly.** Only `NAME: value` lines, comments (`#`) and blank
  lines; a value is one word or number, quoted or not, except
  `KIT_REVIEW_SKILLS`, whose value is names joined by commas with no
  spaces (`KIT_REVIEW_SKILLS: acme-code-review,acme-api-rules`). A name the kit does
  not read (a typo, or a secret's name), a name set twice, an indented
  line, a list or a mapping (or a byte-order mark before the first line)
  fails every workflow's run, naming the line but never printing it, until
  the file is fixed. The review and the scan then fail too, recording no
  verdict and a scan that did not complete, even when switched off: the
  settings that would switch them off are unknown.
- **Yours, not the kit's.** `install.sh` neither seeds nor overwrites it,
  and the update check never reports it.

### Repository review skills

A repository can keep review rules of its own in a skill, such as
`.agents/skills/acme-code-review/SKILL.md`, named in `AGENTS.md`'s
`## Project specifics` so the reviewer reads it first (`review-guidelines`
says so). The review reads such a skill from the base branch, as it reads
`review-guidelines`, once the skill is listed in `KIT_REVIEW_SKILLS`:

```yaml
KIT_REVIEW_SKILLS: acme-code-review
```

- **The list comes from the default branch.** It is a setting, read from
  the settings file on the default branch or a repository variable, so a
  pull request cannot add, drop or rename a skill for its own review; a
  change to the list applies once it merges.
- **The whole directory.** Before the reviewer starts, the review job
  replaces each listed `.agents/skills/<name>/` in the checkout with the
  base branch's copy, its reference files included, and removes files the
  pull request added there. Only that directory is restored, so keep
  everything the skill relies on inside it: a file it points to elsewhere
  is still the pull request's copy. The base's `.gitattributes` apply to the
  restored files, not the pull request's, and a `CLAUDE.md` in a restored
  directory is removed like any other. All three runners read that checkout.
  Their prompts list the restored repository review skills
  with a regular `SKILL.md`. Under *Limits*, the report names each
  unlisted repository skill in `## Project specifics` and any first-adoption
  fallback. The reviewer uses `show` for references outside the restored
  set. Missing evidence is a limit, never proof the base lacks a file.
- **First adoption.** A listed skill whose `SKILL.md` the base branch
  does not have yet keeps the pull request's copy, as the kit's own skills do on the pull
  request that installs the kit, and the run's log says so. A name neither
  side has is a warning in the log, most likely a typo.
- **A real directory on the base.** A listed skill must be a directory on
  the base branch, not a symlink to one: git does not follow a link the
  base commits, so a skill whose directory, `.agents/skills` or `.agents`
  is a link or a file there is not read from the base, and the run's log
  warns. If the directory exists but its `SKILL.md` is a symlink or a
  directory, the workflow still restores it and warns. The prompt lists
  only restored skills with a regular `SKILL.md`.
- **Symlinks.** A skill directory, or a parent of one, that the pull
  request made a symlink is unlinked before the restore, leaving its
  target untouched, and every symlink left in the checkout is removed
  afterwards, as for the other restored files.
- **Names only.** Each name is lowercase letters and digits in
  hyphen-separated runs, at most 64 characters, so a name cannot be a path
  or leave `.agents/skills/`; anything else fails the settings job, naming
  where the value came from. The `SKILL.md` of `review-guidelines` and of
  `github-pr-review` is always read from the base; listing either restores
  its whole directory instead, and listing another of the kit's skills
  makes the review read the base copy of it too. Neither weakens the
  review.

The security scan uses its own skill and
`.github/security-review-instructions.md` for scan rules. Repository
review skills describe what code review should focus on, so the scan
treats them as pull request content and uses the pull request's copies
when it reads them, even when `KIT_REVIEW_SKILLS` lists them.

Each model workflow and the update check runs a short `settings` job first
(the issue-link check reads its settings in its one job, below): a job's `if:` and
`timeout-minutes` can read only repository variables and earlier jobs'
outputs (GitHub's context availability table,
<https://docs.github.com/en/actions/reference/workflows-and-actions/contexts>,
read 2026-10-26), so the settings job reads the file and the variables,
checks every value and passes them on, and the workflow's main job runs
only when its switch is on. It runs on every event the workflow would
otherwise consider, the workflow switched off included, unless the switch
is an explicit `off` in a repository variable or the timeout is a
repository variable (below): a few seconds of
runner time, free on public repositories; on private ones GitHub rounds
each job's time to a whole minute
(<https://docs.github.com/en/billing/reference/actions-runner-pricing>,
read 2026-10-26), so with every workflow off a pull request event can
still cost up to three billed minutes (the review's and the scan's settings
jobs, and the issue-link check's one job) and an issue event one. The settings
jobs run on `ubuntu-slim`, a one-core runner billed at a third of the
standard Linux runner's per-minute price (the same page, and
<https://docs.github.com/en/actions/reference/runners/github-hosted-runners>,
both read 2026-11-16).

Setting a workflow's timeout as a repository variable
(`KIT_REVIEW_TIMEOUT_MINUTES`, `KIT_SECURITY_TIMEOUT_MINUTES`,
`KIT_TRIAGE_TIMEOUT_MINUTES`) leaves its settings job out: the timeout is
then known before a runner starts, so the main job reads and checks the
settings itself, and takes `timeout-minutes` from the variable, else the
settings job's output, else the default. An explicit `off` in a repository
variable for a switch (`KIT_REVIEW_MODE`, `KIT_SECURITY_SCAN`,
`KIT_ISSUE_TRIAGE`) skips the workflow's jobs before a runner is allocated;
an unset switch still lets the settings file turn the workflow on.
The same explicit `off` for `KIT_ISSUE_LINK_CHECK` skips the issue-link
check before a runner is allocated.
Disabling a workflow in the repository's Actions settings is the operator's
own action, which no workflow reads. Without these variables the settings
job runs as before. A timeout value the settings check would refuse may
fail when the job is created, with a less specific message, since
`timeout-minutes` reads it before any step runs. A body edit the settings
job would have skipped now starts the main job, which reads the settings
and skips before any checkout or base fetch: that event runs no model, but
gains no runner saving (one main-runner allocation).

The review's and the scan's settings jobs also decide their main job's
skip early. A body edit that changed nothing the last review report
reviewed against (its closing references, the base branch's commit, the
title and, in mode `push`, the head) skips the review job altogether,
unless another run of the review is still in flight on the branch or the
head, or any dispatched review is, when the review job waits and decides
as before. An edit, or a push in mode `open`, that the scan record already
covers skips the scan job. A skipped job reports success to branch
protection, as the job's own skip did; any error in the early decision
leaves it to the main job, and a re-run always decides in the main job.
One difference: such an edit by an actor without write access is now
skipped instead of refused, as the scan already did; nothing is reviewed
and no key is spent either way.

A push can cancel an older settings job. For eligible pushes with valid
settings, only the repository variable `KIT_REVIEW_MODE=push` requests
cancellation of a running review. If only `.github/gh-agent-kit.yml` sets
`KIT_REVIEW_MODE` to `push`, the new review waits, even when the settings
job resolved the mode. This holds with or without the timeout variable.
Edits and pushes in `open` mode may skip after waiting. Check the report
and verdict for the commit under review.

## 4. Merge the install pull request

Merge the pull request from step 1. Issue forms, workflows that run on
issue events, on a schedule (the weekly sweep and the update check) or by
hand (*Run workflow*), and the settings file work only from the default
branch (GitHub's "Events that trigger workflows" and "Configuring issue
templates for your repository", read 2026-10-27), so an issue opened
before the merge starts nothing.

## 5. Check the first runs

- With `KIT_ISSUE_TRIAGE` set to `on`, open a Task issue through the form:
  the `issue-triage` workflow runs, and the issue gets a type, a priority
  and `triaged` (or `needs-operator`), and a `## Triage` comment.
- Open a pull request: the `pr-review` workflow posts a
  `## Review R1` comment and inline findings and sets the
  `pr-review verdict` check on the head. A passing verdict is not an
  approval: the kit never approves or merges a pull request, so merging
  stays your decision ([The verdict check](#the-verdict-check)).
- On the same pull request, the `security-scan` workflow posts a
  `Security scan` record comment and inline comments for findings on the
  changed lines (at most 30 a run, each once per line and finding). The
  record says:
  - whether the scan completed, and what it found: "completed, no
    findings", or the first 30 findings with their severity and place,
    descriptions shortened, and the rest in the run's log;
  - how many candidate findings the verification run kept (the ones it
    dropped are listed with its reasons in the run's log, under *Apply the
    verification*, unless the repository's public-content check withholds
    the list);
  - the first 20 files without a text diff, which the scan did not inspect
    (the run's log lists them all);
  - on a repository that ships a public-content check, how many findings
    the check withheld and the kinds it found in them, never their text.

  A run that fails, or is cancelled on the head the pull request still has
  (its time limit included), says so at the top of that comment, with a
  link to its log. It still lists the findings, and any files the scan did
  not inspect, when the scan itself finished (marked unverified when the
  verification did not).

Claude Code and OpenCode log cost and token counts. Claude Code runs
and OpenCode scans show the result subtype and turn count. OpenCode
review and triage show the step count and why the last step ended.
Both runners can show errors and an excerpt of the last message.
The scan applies the base branch's [public-content check](#public-repository-content),
when present, before printing this text. Review and triage withhold it
when the check closes the run over a private repository name.

Hosted OpenAI uses the workflow step status and reports failures with
an annotation and a sanitized diagnostic when available. Its runner
omits result summaries, cost and token counts, raw API errors and the
model's last message from the log.

While the security scan's model runs, its step also prints a progress line
a minute, so that a run its time limit cancels still shows how far it got
([The security scan](#the-security-scan)).

### When a model run fails

On OpenAI the kit retries a transient Responses request at most once
per run, within the time budget. It resends the same input and tool
results without repeating completed tool calls. It respects
`x-should-retry: false` and treats exhausted credit or spending limits
as a billing failure, even on HTTP 429. See OpenAI's
[error codes](https://developers.openai.com/api/docs/guides/error-codes)
(checked 2026-12-27). Invalid credentials, unsupported settings, refusals
and malformed results fail the run.
Reaching the turn limit with a tool call outstanding also fails it.
The runner reports the error class without logging raw API responses.

A run that reached the model and failed ends its step with one annotation,
which names the cause as one of these classes, after `cause:`. The
annotations for a step that stopped before the model ran, or for a run the
MCP server closed on a private repository name, name no class and say what
happened instead: a missing key secret, a model or effort setting the
pinned OpenCode does not list or offer, OpenCode's model list that could
not be read, OpenCode's model-list server that did not start, and a run
the MCP server closed on a private repository name.

| Class | What it covers |
| --- | --- |
| capacity refusal | Go turned the request away as at capacity (`ttft_admission_refused`) |
| provider overload or server error | an overload, a server error (5xx), a dropped connection, or the provider's own timeout (408 included) |
| rate limit | a rate limit (429) without evidence of an exhausted allowance. OpenAI uses the structured error code and type. |
| key or credit | a refused key (401, 403), no credit (402), a used-up balance or usage allowance (a 429 included) or a provider's authentication error |
| turn limit | the run used every turn or step it may (`KIT_*_MAX_TURNS`) |
| time budget | the workflow's own stop: a carry-on's wait no longer fit in the job's time limit, or the review's second ask for its report ran past it |
| runner shutdown or cancel | the workflow's own: the runner stopped the step with SIGINT or SIGTERM, as it does when the job is cancelled (its time limit included) or the runner is shutting down. Not carried on, since the runner is going away: on a failed job, the run's failed jobs are re-run once ([A run whose runner shut down](#a-run-whose-runner-shut-down)) |
| other | anything else, an unknown model included |

From the CLI's first call on, a step the runner stops ends its CLI (and,
while it lists the model, OpenCode's model-list server) and
what the CLI started. It sends them SIGTERM and then, after 3 s, SIGKILL
to what is left, including the groups that the processes it started
directly lead. It then annotates
*runner shutdown or cancel* with the signal, as in `the step was stopped
by SIGTERM`, and exits with 128 plus the signal's number. The runner
signals the step's shell alone: SIGINT, then SIGTERM 7.5 s later, then a
kill 2.5 s after that (`src/Runner.Sdk/ProcessInvoker.cs` in
actions/runner, read 2026-12-09). Before this, the step's shell held
SIGINT until the CLI's run was over, then died on SIGTERM with no
annotation. The CLI was left running until the runner's clean-up at the
end of the job. A shutdown also shows as
the runner's own `The runner has received a shutdown signal` line in the
job's log. The check-run annotations leave that line out. The job then
ends as failed, not cancelled, and its later steps are skipped, `always()`
steps included. That is how two runs on 2026-12-06 ended, at exit status
143 ([#146](https://github.com/bydradev/gh-agent-kit/issues/146)).

When the CLI itself ends by a signal, its annotation gives the signal
after the exit status, as in `exit status 137, ended by SIGKILL`, and the
class is the classifier's.

A `data` or `data.metadata` field that is not an object is ignored, as if
it were absent, so the error's other fields decide its class.

The annotation carries only the class and the exit status, never
the provider's message, which can carry the model's or the repository's
text; the message stays in the run's log, which a public repository's
public-content handling treats as before. The classifier is written into
the run's temporary directory by the workflow (*Write the model-error
classifier*), never read from the checkout. It reads the structured fields
where the CLI gives them: Claude Code's `subtype`, and OpenCode's v2
`Session.StructuredError` (`type`, `message`, `status`, `response.body`;
`packages/schema/src/session-error.ts` at v2.5.1), as well as v1's error
name, `statusCode`, `metadata.code` and `isRetryable` (1.19.3's `APIError`
and `ProviderAuthError`, `packages/core/src/v1/session.ts`,
`packages/opencode/src/session/message-v2.ts` and
`packages/opencode/src/provider/error.ts`, read 2026-12-07). v2's
`provider.auth`, `provider.go-limit`, `provider.budget-limit`,
`provider.model-budget-limit`, `provider.free-limit`, `provider.quota`,
`provider.chatgpt-limit`, `provider.chatgpt-workspace-limit` and
`provider.go-access` are *key or credit*;
`provider.rate-limit` is *rate limit*; `provider.internal`,
`provider.transport` and `provider.timeout` are *provider overload or
server error*. Without a status code, an error whose `metadata.code` names
one of OpenCode's own transport errors (a reset connection, a failed
decompression, a header time-out, a broken response stream) is a passing
error, unless it is marked not retryable or its message says an allowance
is used up (below).
`isRetryable` alone does not make one, since 1.19.3
sets it for every in-stream error it does not recognise, but without a
status code an error marked not retryable is never passing, a transport
error's included (a status code decides first: a 503 marked not retryable
is still an overload). 1.19.3 itself marks all four transport errors
retryable (`fromError` in `message-v2.ts`, lines 641-691 at v1.19.3, read
2026-12-08), so the rule guards against a later pin.

An error whose message says plainly that a balance or usage allowance is
used up is *key or credit*, not *rate limit*, whether it comes with status
429 or with no status code: a `usage limit` (but not Claude Code's
throttle, `not your usage limit`), a `spend limit reached` or a hit
spend limit, `insufficient` quota, credit, balance or funds, a `credit
balance`, `out of credits` or `allowance`, or credits or an allowance
exhausted, depleted or used up. An allowance refills only when its window
ends, often hours or a month away: no wait the job can afford refills it,
so the run fails at once instead of carrying on. A retry count in the
message changes nothing, nor does a transport code in `metadata.code`,
overload or turn-limit wording. Only Claude Code's turn-limit subtype,
OpenCode's `ProviderAuthError` (*key or credit* anyway), Go's capacity
refusal, a status code other than 429 and an explicit `API Error: 4xx`
other than 429 decide before the allowance.

A quota's words alone do not make an allowance: providers use them for
per-minute limits too, as Google's `Quota exceeded for requests per
minute.` does. So on a 429 a message such as `Quota exceeded`, `Daily
quota exceeded`, `Monthly quota exhausted`, `You exceeded your current
quota` or `token_quota_exceeded` stays a rate limit, as do `rate limit
exceeded`, `too many requests` and Claude Code's throttle; without a
status code such a text classes as it did before (a quota's words are *key
or credit*, a rate-limit word *rate limit*). The trade-off: an allowance
that a provider words only as a quota, on a 429, is carried on as a rate
limit, waiting through the carry-ons (up to three on OpenCode, one rerun
in the first turn on Claude Code) or until the job's time budget, before the run fails on it.

Sources, read 2026-12-08: Claude Code's error reference for its own texts
(the throttle, `You've hit your individual usage limit`, the spend limit
and `Credit balance is too low`); OpenCode's tests on its `dev` branch at
commit e1ab2c8, `packages/core/test/plugin/provider-google-ai-plan.test.ts`
(lines 289-301, Google's per-minute quota) and
`packages/ai/test/provider-error.test.ts` (lines 466-536, Go's
`GoUsageLimitError`, Z.ai's `Usage limit reached for 5 hours` and
`Insufficient balance or no resource package`; lines 608-626, Cerebras's
`token_quota_exceeded`). Other providers' wordings in the tests (Gemini,
Azure OpenAI, OpenAI, the Anthropic API) are unverified examples; a
provider that words its limits otherwise falls by the words it uses.
OpenCode 1.19.3 recognises Go's used-up allowance by `GoUsageLimitError`
in the response body, and reads a `retry-after` header when one is
present (`packages/opencode/src/session/retry.ts`, lines 112-144 at
v1.19.3, read 2026-12-08); the classifier reads that body as a usage
limit. OpenCode's dev-branch test above pairs it with status 429; which
status Go answers with it to 1.19.3 is unverified. Go
starts every upstream error with "Upstream request failed", so that prefix
says nothing about the cause. Claude Code's result has no status field, so
there, and for an OpenCode error without a status code, the error's text
decides, by patterns taken from Claude Code's [error
reference](https://code.claude.com/docs/en/errors) (read 2026-12-07) and the
errors seen from Go; an explicit `API Error: 4xx` other than 408 and 429 is never
passing, whatever numbers its message holds, and text the patterns do not
match is *other*. How Claude Code words an error in its print-mode result
is unverified beyond that page and may change with a new pin.

On OpenCode, the review, the scan, its verification and triage carry a
capacity refusal and a passing error on in the same session ([OpenCode
CLI](#opencode-cli)). On Claude Code, which retries a passing API error
itself (up to 10 times, its error reference says), a run that ended in
error within its first turn, with nothing posted according to the MCP
server's state file (the scan and its verification post nothing), on a
capacity refusal, an overload or server error or a rate limit, runs once
more a minute later; a second failure is final. Any other failed run,
including a refused key, no credit or an unknown model, is not run again.
The rerun, its minute's wait included, is not checked against the job's
time limit: a job that runs out of time during it ends with GitHub's own
time-out message, not one of these classes.

### A run whose runner shut down

A GitHub-hosted runner can shut down in the middle of a job, which then
fails with exit code 143. `rerun-on-runner-shutdown.yml` starts when a
`pr-review`, `security-scan` or `issue-triage` run completes, and re-runs
that run's failed jobs once when a failed job shows the runner shut down:
its log has the runner's line `The runner has received a shutdown signal`
(which its annotations leave out), or a model step annotated *runner
shutdown or cancel*. A notice on its own run says which job and why.

- Only a run's first attempt is re-run, so a second shutdown is left
  failed, and the listener takes no runner for a run that succeeded, was
  cancelled or was already re-run.
- A job that was cancelled (a newer push, its time limit, a cancel by
  hand) is not re-run, even with the annotation.
- A run whose sweep `dispatch` job failed is not re-run, since that job
  may have started some issues' runs already. The next sweep lists eligible
  issues again. See [Sweep](#sweep).
- A job stopped at its time limit (its annotation says it exceeded the
  maximum execution time) is not taken for a shutdown.
- A pull request's run is re-run only while the pull request is open and
  its head is still the run's: a re-run replays the old event, so it would
  otherwise cancel the new head's review or scan and run the model on a
  head nobody needs. A fork's run is never re-run.
- A run someone re-ran by hand in the meantime is not re-run again.
- A log or annotation list it cannot read counts as no shutdown: the run
  is left failed, as before. A run's job list, the pull request or the
  re-run request that fails fails the listener's own run instead, which
  then shows red in the Actions tab.
- A step that prints the runner's line, or the annotation, as an error of
  its own can start the re-run too, still at most once a run.
- The re-run spends Actions minutes and, when it reaches the model,
  provider credit again.

It runs no model and no checkout, on `ubuntu-slim`, with `actions: write`
(to read the run's jobs and logs and re-run them), `checks: read` (the
annotations) and `pull-requests: read` (whether the pull request is still
open at the run's head) only. A re-run keeps the privileges of the run's original
actor, not of the token that re-ran it (GitHub's contexts reference,
`github.actor`, read 2026-12-11), so the review's and the scan's
write-access checks see the same actor as before. `workflow_run` starts
only from the workflow file on the default branch (GitHub's "Events that
trigger workflows", read 2026-12-11), so a pull request cannot change it
for its own runs, and it does not run until it is merged. It has no
setting: to turn it off, disable the workflow in the repository's Actions
tab.

<a name="local-pre-pr-review-and-scan-with-codex"></a>

## Local pre-PR review and scan

The installer creates `.github/scripts/review-local.mjs` when missing.
It accepts the same launcher with LF or uniform CRLF checkout line
endings and leaves its bytes untouched. Any other difference stops the
install even when the lock lists the file as managed. Inspect the file,
save it aside and retry.
Upgrades normally update the implementation in `codex-review-local.mjs`.
Run the installer with exclusive write access to the target checkout.
Creating the launcher requires hard-link support within its target
directory to protect a file created there during installation.
`--check` writes nothing and cannot verify that support. If installation
fails, correct the cause and rerun it successfully before using the kit.

Use `.github/scripts/review-local.mjs` with its sibling
`.github/scripts/codex-review-local.mjs`. Extract both from the same
verified kit commit into one fresh private directory outside the
repository under review. Start in a trusted kit checkout with a trusted
PATH and set `kit_ref` to the verified tag or commit used for your install.

```sh
kit_commit=$(git --no-replace-objects rev-parse --verify --end-of-options "${kit_ref:?set kit_ref to the verified kit tag or commit}^{commit}") &&
review_dir=$(mktemp -d) &&
node_bin=$(command -v node) &&
test "${node_bin#/}" != "$node_bin" &&
reviewer="$review_dir/review-local.mjs" &&
git --no-replace-objects show "${kit_commit}:.github/scripts/review-local.mjs" > "$reviewer" &&
git --no-replace-objects show "${kit_commit}:.github/scripts/codex-review-local.mjs" > "$review_dir/codex-review-local.mjs" &&
test -s "$reviewer" &&
test -s "$review_dir/codex-review-local.mjs"
```

On macOS or Linux, use Node, Git 2.45 or later and the selected CLI on
the trusted PATH. For Claude Code on Linux, install `bubblewrap` and
`socat` for [subprocess isolation](#data-and-access). They must be on the
child PATH, which uses the directory of the resolved Node binary and
`/usr/bin`, `/bin`, `/usr/sbin` and `/sbin` outside the reviewed checkout.
Both `review` and `scan` accept `--runner`. Obtain the operator's approval
to send the check's inputs to the selected provider for this repository
and purpose before running it.

| Runner | CLI and credential | Default model | Review effort | Scan effort |
| --- | --- | --- | --- | --- |
| `claude-code` (default) | Claude Code 2.1.352 and `ANTHROPIC_API_KEY` | `claude-opus-5-6` | `medium` | `xhigh` |
| `opencode` | OpenCode 2.5.1 and `OPENCODE_API_KEY` for Go | `deepseek-v4.1-flash` | `high` | `max` |
| `codex` | Codex CLI, saved sign-in or `CODEX_API_KEY` | `gpt-6.2-sol` | `high` | `xhigh` |

The Codex commands were checked with Codex CLI 0.180.0 on 2026-12-27.
A key uses a temporary Codex home. For saved sign-in, the selected
`CODEX_HOME` must be outside the checkout and contain no global
`AGENTS.md` or `AGENTS.override.md`. A separate authenticated Codex home
lets you keep your normal global guidance.

Use `--model <id>` and `--effort <level>` to override the defaults.
Confirm your CLI and account support the combination. Codex accepts
`ultra` in addition to the [hosted effort levels](#hosted-openai) when the
CLI and model support it. OpenCode requires a Go model and checks the
selected effort against its variants. Use `--effort default` to let the
Go model choose its own effort. A different Go model already uses its
own effort when you omit the flag. Scan verification uses
the same runner, model and effort as the scan. Local pre-PR runs resolve
provider, model and effort from the command-line flags and defaults
above, independently of hosted settings. They run without `gh` or a
GitHub connection when the refs and their Git objects are available
locally. If the selected runner or credential fails, the run stops with
a diagnostic.

For Claude review, `review-local.mjs` uses the selected model's CLI
effort when you override only the model with a different one.

When moving from `codex-review-local.mjs` to `review-local.mjs`, specify
`--runner codex` for Codex runs. Both launchers use the updated defaults
for the selected runner. To resume reports made with previous defaults,
pass the model and effort recorded in the reports. A Codex review
that used the former default needs `--effort xhigh`. A Claude review
on Opus 5.5 at medium needs `--model claude-opus-5-5 --effort medium`.
For an OpenCode report with unset effort, pass `--runner opencode` and
`--effort default` with the report's model. For the separate hosted mode, see [The local security scan](#the-local-security-scan).

After the setup above succeeds, change to the repository whose commits
you want to review. The launcher requires full Git history to cover the
entire commit-message range. In a shallow clone, run `git fetch --unshallow`
before running either mode. Use the trusted launcher and Node path from
the same shell, keeping the trusted PATH in effect.

```sh
# Use Claude Code for both checks.
"$node_bin" "$reviewer" review --base origin/main --head HEAD > "$review_dir/review-1.json"
"$node_bin" "$reviewer" scan --base origin/main --head HEAD > "$review_dir/scan-1.json"
```

Check the exit status of each command you run.

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | Clean for the supplied committed material | Check the independent review and other repository gates. |
| 2 | Findings | Trace each finding, fix or refute it with evidence and repeat. |
| 3 | Incomplete or failed | Resolve the diagnostic and rerun. Never substitute another review for a failed native check. |
| 4 | Partial coverage | Address any findings and complete the supplemental review below. A partial report alone never clears the gate. |

The command reports missing evidence and common CLI, authentication and
service failures on stderr without echoing raw provider output.
Each completed report includes the mode, resolved commit IDs,
model, effort, round, covered files and findings. Claude Code and OpenCode
reports identify the runner explicitly. Codex accepts earlier reports
without a runner field. A follow-up requires the same runner, model,
effort, resolved base and merge base. If any change, start a new review
or scan and reassess earlier findings against the new committed evidence.
After committing fixes, rerun the applicable command with `--previous`
pointing to its prior report and redirect to a new file. Each round
rechecks the committed change. For example, run the review again against
the new `HEAD`.

```sh
"$node_bin" "$reviewer" review --base origin/main --head HEAD \
  --previous "$review_dir/review-1.json" > "$review_dir/review-2.json"
```

Iterate locally and batch fixes before pushing to reduce hosted workflow
runs. Count only hosted review rounds toward the three-round escalation
rule in [the issue workflow](../.agents/skills/github-issue-e2e/SKILL.md#5-handle-review-findings).
Remove the private reports and launcher when finished.

Add `--context <repo-relative-path>` for a whole supporting file, such
as an unchanged caller, test or configuration file. Use
`--context-lines <repo-relative-path>:<start>-<end>` to supply only a
specific excerpt, for example `--context-lines src/caller.js:45-90`.
Line numbers are inclusive and one-based, with positive decimal numbers
and no leading zeros. Excerpts preserve LF and CRLF endings and any final
unterminated line. Bare carriage returns and Unicode line or paragraph
separators cause excerpt validation to fail. Each path can appear once,
with up to 32 supporting files in total. Both options read regular UTF-8
text files from the reviewed head, subject to the 256 KiB Git read limit
per file. Only the selected bytes count toward the context input limit,
and the entire prompt still has to fit its own budget.

The report lists all supporting files in `coverage.contextPaths`.
When excerpts are supplied, `coverage.contextRanges` gives each
excerpt's path, first and last line numbers and total line count.
The reviewer treats the excerpt as evidence for the selected lines.
If omitted lines contain essential evidence, the run is incomplete
(exit 3). In a partitioned run, an essential gap outside the current
partition in a changed file supplied only as an excerpt is recorded as
a limit in the partial report (exit 4) once any applicable scan
verification completes. The limit requires supplemental review.
A range spanning every line counts as whole-file context. Both options
add head evidence alongside the committed patch. Repeat the applicable
context options on follow-up runs and check the line numbers against the
new head.

Review loads skills listed in the committed base `KIT_REVIEW_SKILLS`
setting. Hosted overrides do not apply locally. The runner also follows
local Markdown links to `.agents/skills/<name>/SKILL.md` in the applicable
base `AGENTS.md` files under *Project specifics*, up to the next level-one or
level-two heading. Inline links can have optional titles. Simple labels without
nested brackets can wrap within one paragraph, including list items with
aligned or hanging continuation indentation (using four-column tab stops) and
block quotes with explicit `>` prefixes. The runner recognizes full,
collapsed and shortcut reference links with destinations defined on a single
line elsewhere in the same file. A definition line starts with `[label]:`
after up to three spaces and can directly follow prose without a blank line.
Collapsed and shortcut reference labels can also wrap within those paragraphs.
The runner ignores links inside HTML comments in Markdown, code spans, fenced
code blocks and raw-text HTML blocks such as `<textarea>`. A single-line link
can be recognized on an indented line or inside ordinary HTML. Multiline
comments embedded in ordinary HTML are outside the supported subset. Put
fenced examples, wrapped links and reference definitions in Markdown outside
ordinary HTML blocks such as `<div>`. Register a required skill in the committed base
`KIT_REVIEW_SKILLS` for review, or supply each trusted path with
`--base-skill .agents/skills/acme-code-review/SKILL.md` for either mode when using other Markdown forms.
Check the list before running. Each selected skill includes its nonempty
committed text references within that directory. A missing or empty
required skill blocks completion.

The native review covers committed material. Give the independent
fresh-eyes reviewer the operator request, issue criteria, proposed PR
text, validation results and all outstanding findings. Require that
reviewer to check the complete change against this evidence before
opening the PR. Run the repository's publication checks separately,
including any checks of intermediate commits. A final patch omits lines
added in one commit and removed in a later one.

When the scan finds candidates, the selected runner starts a fresh
verification session with the same committed evidence. Inspect the
retained findings and the reasons for exclusions. Incomplete verification
blocks the scan with exit 3, including when the verifier needs missing
evidence from another partition.

#### Supplemental coverage

The runner splits large changes by path to keep each prompt within
256 KiB, reserving 42 KiB for verification in scan mode. It checks the
supported portions and lists any omitted evidence in `coverage` under
`unreviewedPaths`, `unreviewedCommits` and `unreviewedPriorFindings`.
Examples include binary assets, submodules and oversized individual
patches. Multiple partitions always require a cross-partition review,
even if every path was reviewed. If a partition needs evidence from a
changed file outside it, the report's `limits` name the path and the
partition that needs it, numbered from one. Check those dependencies in
supplemental review. Missing evidence outside the change or an unverified
scan candidate still blocks completion.

The runner limits a change to 2,048 paths and 32 partitions. Git's
change inventory, commit log and each JSON report are individually
limited to 2 MiB. Exceeding these limits stops the run with exit 3.
Split the change and rerun.

For exit 4, use the report's base and head commits for all remaining work.

1. Assign separate read-only reviewers for kit review and scan,
   independent of fresh-eyes review. Apply the trusted base criteria to
   every uncovered path, commit message and outstanding finding. Check
   interactions across partitions and with the rest of the change.
2. Verify scan candidates independently. Complete applicable checks such
   as visual and privacy review of screenshots.
3. Record the revisions, coverage, findings and evidence alongside the
   native reports. Require complete, clean combined coverage. If any
   part cannot be verified, stop and report the blocker.

#### Data and access

The command supplies the committed patch, selected supporting files or
excerpts, applicable base guidance, including the full applicable base
`AGENTS.md` files, and earlier findings to the selected runner.
Review also sends commit messages and trailers in the selected range.
The patch can contain removed material. Review these inputs for sensitive
data before running. Use a trusted CLI installation and host
configuration. The model receives the supplied evidence without repository
access through shell, file, web or MCP tools.

Codex runs in a scratch working directory with a read-only sandbox,
ephemeral sessions and user config disabled. Host-level Codex policy can
still apply. Claude Code and OpenCode use isolated temporary working and
configuration directories and receive only the selected provider's
credential. The command checks the CLI version without the key and
refuses recognized host-managed settings that could override the
restrictions. See [the review workflow](../.github/workflows/pr-review.yml)
for the Linux sandbox setup.
Review the CLI documentation for
[Claude Code's tool restrictions](https://code.claude.com/docs/en/cli-reference)
and [OpenCode's standalone mode](https://opencode.ai/v2/docs/cli/),
checked 2026-12-27.

The commands produce private local reports. Required hosted checks still
apply. Only [the hosted scan stand-in procedure](#the-local-security-scan)
can produce a result for readiness reporting after qualifying failures.

Codex references checked on 2026-12-27:
[non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode),
[CLI flags](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-exec)
and [models](https://learn.chatgpt.com/docs/models?surface=cli). Git's
local-object and committed-attribute options are documented in
[Git 2.45](https://git-scm.com/docs/git/2.45.0).

## Costs

Observed on a small Next.js repository with Opus for review and Sonnet for
triage (2026-10-21): a first full review of a pull request about $0.80, a
follow-up review of a further push $0.30 to $0.60, and a triage run about
$0.10. Check the Console's usage page for your own key after the first
runs.

The scanner runs once and starts a fresh verification run when there
are candidates. On Claude Code, one scan on Opus at the CLI's default effort
that found nothing cost $0.36 in 8 turns (on the pull request that added the
scan, 2026-10-23). The Anthropic scan now defaults to `xhigh`. Check CLI scan
and verification costs in their logs, and check hosted OpenAI costs in your
OpenAI project's usage dashboard. Set `KIT_SECURITY_EFFORT` lower to trade
depth for cost.

Choose model, effort and turn limits in step 3. Higher effort can increase
token use and runtime. Opus 5.6 and Sonnet 5.6 support all five levels
in the settings table. For other models, check [Anthropic's effort
guide](https://platform.claude.com/docs/en/build-with-claude/effort).
[Claude Code](https://code.claude.com/docs/en/model-config) can lower an
unsupported level to one the model supports (both checked 2026-12-28).
The pinned Claude Code 2.1.352 sends the requested 5.6 IDs and efforts
but may warn that it assumes a 1M context window. That matches the
published [Opus](https://platform.claude.com/docs/en/models/opus-5-6/overview)
and [Sonnet](https://platform.claude.com/docs/en/models/sonnet-5-6/overview)
limits (checked 2026-12-28).
`--max-budget-usd` is also available on the pinned CLI and can be added to
each workflow's *Run the …* step.

## OpenCode Go

[OpenCode Go](https://opencode.ai/v2/docs/console/go/) is a monthly
subscription ($10 Go, $40 Go Plus) to open models, each with its own dollar
allowance: 20% of the month's per 5 hours, 50% per week.
`KIT_REVIEW_PROVIDER=opencode-go` runs the review on it,
`KIT_SECURITY_PROVIDER=opencode-go` the scan and its verification, and
`KIT_TRIAGE_PROVIDER=opencode-go` triage, in [OpenCode's
CLI](#opencode-cli) with the same skills, MCP server and tool restrictions
as the Claude Code runs. Set the `OPENCODE_API_KEY` secret to a key from
the workspace with the subscription, and `KIT_REVIEW_MODEL`,
`KIT_SECURITY_MODEL` or `KIT_TRIAGE_MODEL` to a Go model id. All three
default to `deepseek-v4.1-flash`. For the review and the scan it is the
only model tested that reviews close to Opus and fits Go Plus at the volume
measured, 644 pushes a month ([the 2026-10-25
report](reports/2026-10-25-review-models.md)). For triage it is the closest
of the three Go models backtested (63 runs on 21 issues each). It matched
Sonnet 5.5 on issue type and on whether to ask questions or plan, but set
priority one level high in 17 runs ([the 2026-10-25 triage
report](reports/2026-10-25-triage-deepseek.md)). Qwen3.8 Flash and MiniMax
M3.1 Flash did worse: both raised priority in 28 runs and left an issue
untriaged in 2 ([the 2026-10-26 triage
report](reports/2026-10-26-triage-go-models.md)). Jobs on the same model
share its allowance.

**Run Go's models in OpenCode's CLI, not Claude Code.** Each workflow's
runner setting (`KIT_REVIEW_RUNNER`, `KIT_SECURITY_RUNNER`,
`KIT_TRIAGE_RUNNER`) can still put a Go model in Claude Code, but the kit
does not recommend it, and the run warns when it does. On 2026-10-28, in
Go's peak hours, every review DeepSeek V4.1 Flash ran in Claude Code on
GitHub's runners reached the 30-minute limit with no verdict, a two-file
documentation change among them. Run locally on one of those pull requests,
it thought 10,000 to 34,000 tokens a turn and was still going at 30
minutes; `--effort low` and `CLAUDE_CODE_DISABLE_THINKING` each cut that to
about 6,000 and did not finish in 15 and 20 minutes. The same review in
OpenCode's CLI, on the same key and model, finished in about 7 minutes
(twice) at under 2,000 reasoning tokens a step on average, and OpenCode's
CLI scanned the pull request in 87 seconds where Claude Code took 3 minutes
41 seconds ([OpenCode CLI](#opencode-cli)). Both ran at effort `high`:
Claude Code sends it, and OpenCode's CLI sends none, which DeepSeek runs as
`high` ([DeepSeek's thinking
mode](https://api-docs.deepseek.com/guides/thinking_mode), read
2026-10-28). So the effort level does not explain it: Claude Code reaches
Go through Go's Anthropic-style endpoint, which Go translates for this
model ([Go's endpoint table](https://opencode.ai/v2/docs/console/go/) lists
it on the OpenAI-style one, read 2026-10-28), and sends a much larger
prompt. A rerun on 2026-11-01, off-peak and local, tested both: Claude Code
went through that endpoint with a first request of 14,294 input tokens to
OpenCode's 5,632 and finished the same review in 5 minutes 51 seconds, so
neither stopped it that day, and why the 2026-10-28 runs were slow is still
not known. OpenCode's CLI pointed at the Anthropic endpoint had no verdict
at 30 minutes, most likely because its Anthropic client drops the model's
earlier reasoning ([the 2026-11-01
report](reports/2026-11-01-review-runner-endpoints.md)).

What to know first (read 2026-10-23 unless a date is given):

- In Claude Code (the `claude-code` runner), which speaks only the
  Anthropic Messages API, the model must
  answer on Go's Anthropic endpoint. On 2026-10-25 14 did, among them
  `deepseek-v4.1-flash`, `minimax-m3`, `qwen3.8-flash` and `qwen3.7-plus`;
  the GLM models did not. [Go's endpoint table](https://opencode.ai/v2/docs/console/go/)
  lists DeepSeek V4.1 Flash on the OpenAI-style endpoint only (read
  2026-10-26), so Go could stop serving it on the Anthropic one without
  notice: check a model with a dispatched run first. The settings steps
  refuse the `-contributor` models.
- DeepSeek V4.1 Flash costs double at peak, weekdays 01:00 to 04:00 and
  06:00 to 10:00 UTC; the workspace must allow Global under Settings,
  Privacy; and its zero-retention agreement renews monthly (Go's page, read
  2026-10-26). Two of the 12 reviews it was tested on used 78 and 79 of the
  80 turns, so raise `KIT_REVIEW_MAX_TURNS` for larger pull requests.
- The scan's answer comes back through a tool the CLI adds to the session
  ([structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs)),
  so the scan model needs tool use. In Claude Code on Go nothing
  constrains the model to the schema while it writes (the API's schema
  constraint is one of the experimental features turned off); the CLI
  checks the answer and asks again, and a model that never gets it right
  fails the run. OpenCode's CLI does the same with its own tool
  ([OpenCode CLI](#opencode-cli)).
- The run sends the pull request's files and diffs (for triage, the
  issue and the files it reads) to OpenCode and the model's host. Go's page gives each model's retention: most are 0 days
  and not used for training, Claude Haiku 5.5 is kept 30 days, and the
  `-contributor` models train on prompts.
- Go is "designed for OpenCode and other coding agents" and monitors
  traffic for abuse; its page says nothing about CI, and OpenCode's
  [terms](https://opencode.ai/legal/terms-of-service) bar "processes
  that run or are activated while you are not logged into the Services".
  Settle that with OpenCode before relying on it.
- In Claude Code the run log's `cost_usd` is Claude Code's figure at
  Claude prices, not what Go charges; the `tokens` line after it, at the
  model's prices on Go's page, is. OpenCode's CLI logs a cost of 0
  within Go's limits ([OpenCode CLI](#opencode-cli)).
- Claude Code sends an effort level to Go with every request, whatever the
  model: the level `KIT_REVIEW_EFFORT`, `KIT_SECURITY_EFFORT` or
  `KIT_TRIAGE_EFFORT` sets, or with none set its own default, `medium` for
  `claude-haiku-5-5` and `high` for a model it does not know, such as
  `deepseek-v4.1-flash` (the pinned CLI's requests, recorded on 2026-10-27
  with the environment the workflows give it). Its docs suggest it would
  not: `CLAUDE_CODE_ALWAYS_ENABLE_EFFORT`, which the workflows do not set,
  sends effort "even when Claude Code does not recognize the model ID"
  ([Claude Code's environment
  variables](https://code.claude.com/docs/en/env-vars), read 2026-10-27).
- What the level does depends on the model. Claude Haiku 5.5 acts on it:
  `high` used about 1.5 times the output tokens of `low` (three runs
  each), and `max` about 6 times (one run). Go accepted `low`, `high`,
  `xhigh` and `max` for DeepSeek V4.1 Flash without an error, but 11 runs
  showed no consistent change in its token use;
  [DeepSeek's own API](https://api-docs.deepseek.com/guides/thinking_mode)
  takes `low`, `high` and `max` and runs `medium` and `xhigh` as `high`
  (read 2026-10-27). So set a level for `claude-haiku-5-5` as you would on
  the Anthropic API; for DeepSeek V4.1 Flash it makes no reliable
  difference. (Tested on 2026-10-27 through Go with the pinned CLI, one
  turn and no tools, on a counting problem that needs reasoning.)
- The scan defaults to `xhigh` on Anthropic and OpenAI. On Go with
  OpenCode, the default model DeepSeek V4.1 Flash scans at `max`. Go
  with Claude Code uses the CLI's default unless `KIT_SECURITY_EFFORT`
  is set.

### OpenCode CLI

On `opencode-go` the review, the scan and triage run in
[OpenCode's CLI](https://opencode.ai/docs/cli/) unless their runner setting
says `claude-code` (see [OpenCode Go](#opencode-go) for why). The kit pins
OpenCode 2.5.1. The CLI takes any Go model in that release's
own list, including the ones Go serves only on its OpenAI-style endpoints
(GLM, Kimi, MiMo, DeepSeek and others in
[Go's endpoint table](https://opencode.ai/v2/docs/console/go/)); it sends
DeepSeek V4.1 Flash to
`https://opencode.ai/inference/go/openai/v1/chat/completions` (on 2026-12-27:
the base URL and package 2.5.1's `/api/model` gave, and the path of its
requests to a local endpoint).
v2's `opencode models` lists model ids only; the kit checks the model and
its effort variants through `GET /api/model` on a short-lived
`opencode serve` in the isolated home, polling until OpenCode Go's models
appear (20 tries half a second apart, about 10 seconds). Listing models needs
no key, so that server gets a placeholder. The run does not fetch a newer public model list
(`OPENCODE_DISABLE_MODELS_FETCH=1`) or use the workspace's settings from
OpenCode's Console: 2.5.1 loads those when a key is in its own
`OPENCODE_API_KEY` variable
([source](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin/provider/opencode.ts),
read 2026-12-27), so the kit gives the CLI the secret as
`AGENT_KIT_OPENCODE_API_KEY` and leaves that one unset. The secret keeps its
name. So the check and the run use the same list, and a model's endpoint and
the models listed change only with the pin. A model not in the list fails the
run with "the pinned OpenCode does not list" it, naming the setting. A listed
model that the workspace has turned off passes that check, and Go then
refuses it ("Model access is disabled for … in this workspace", tried on
2026-12-27): turn it on in the Console or choose another. The
skills, the MCP server, its tools and the checks after the run are the
same; the workflow holds OpenCode to what the Claude Code run allows (v2
details read 2026-12-24; earlier OpenCode details read 2026-10-26 unless a
date is given):

- Its configuration is given inline in `OPENCODE_CONFIG_CONTENT`, which
  outranks a project's own ([config](https://opencode.ai/docs/config/)), and
  uses v2's native keys: `permissions` is an ordered rules array,
  `mcp.servers` holds the MCP server and its per-phase timeout,
  `providers.opencode-go.settings` holds the Go key and the 10-minute
  `headerTimeout`, `update` is `"disable"`, `plugins` is `[]`, and
  `agents.build.steps` and `agents.title.model` set the step limit and the
  title model. The checkout's settings, `.claude` directory and instruction
  files are not loaded (`OPENCODE_DISABLE_CLAUDE_CODE=1` and
  `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`); `OPENCODE_DISABLE_PROJECT_CONFIG=1`
  excludes the checkout's `.agents` and `.opencode` discovery trees, and its
  home and data directories are a new empty directory under the runner's
  temp directory, so no global configuration, plugin, skill or saved login
  is read. The checkout's `.opencode` directory, `opencode.json` and
  `opencode.jsonc` are removed before the CLI runs: v1 1.19.3 imported the
  plugins they name even when told to ignore the project's configuration,
  which would run the checkout's code beside the Go key (tried on
  2026-10-28); v2's project config switch skips them too, and the kit keeps
  the guard. The diff still shows a change to them. A checkout's `.env` and
  `bunfig.toml`, which a Bun program can load as it starts, stay: traced in
  a directory holding both, OpenCode 2.5.1 (`--version`, `models --standalone`)
  and Claude Code 2.1.352 (`--version`) on 2026-12-24 never opened them
  (1.19.3 was traced on 2026-10-28). Trace again when a pin moves.
- Every [permission](https://opencode.ai/docs/permissions/) is denied
  (the first rule is `*` deny, and the last matching rule wins), and only
  reads, searches and file listing inside the checkout (and, for the scan,
  its input directory) and the run's MCP tools are allowed again. A denied
  tool is not offered to the model at all, so it has no shell, no
  file-writing tool and no network tool. OpenCode's search tools take a
  path and are checked only against their pattern, so before the run `.git`
  moves out of the checkout and every symlink in it is removed, as for the
  security scan. The review's server reads `.git` for its diffs, so it is
  told where `.git` went, and the review, the scan and triage put `.git`
  back after the run.
- The MCP server starts with only its own variables, so it never sees the
  Go key.
- `KIT_REVIEW_MAX_TURNS`, `KIT_SECURITY_MAX_TURNS` or
  `KIT_TRIAGE_MAX_TURNS` is OpenCode's step limit; a run that uses every
  step fails, as on Claude Code.
- An effort setting is added to the model id as `provider/model#variant`
  (v2's replacement for `--variant`), once the pinned release's `/api/model`
  shows the model offers it. Variants differ per model: DeepSeek V4.1 Flash
  offers `low`, `high` and `max` (checked with `GET /api/model` on 2.5.1,
  2026-12-28). OpenCode v2 rejects a variant the model
  lacks (`VariantUnavailableError`, mapped to `provider.no-route`), so the
  run checks the model's variants first and fails with a clear message naming
  the variants there are. With a different model and no explicit effort,
  the model's own default applies. OpenCode's session title
  goes to the model in `agents.title.model`.
  An effort setting made for Claude Code on Go can fail once the runner
  follows the provider: DeepSeek V4.1 Flash has no `medium` or `xhigh`.
  Choose a supported variant, clear the override to use the kit default,
  or set the runner to `claude-code` to keep the old run.
- Every OpenCode run uses `opencode run --standalone --print-logs --format json`
  (v2's `--standalone` keeps a run on a private server instead of the shared
  background service). The review and triage read the JSON event stream
  (`step_start`, `step_finish` with its cost and tokens, `text`, `tool_use`,
  `error`). The scan and its verification use the same run events: the
  prompt carries the schema, and the answer is the final step's last text event:
  one JSON object, alone or as the whole of one code fence, which the
  workflow checks against the schema and then runs through the same checks
  as Claude Code's answer. Nothing is taken from among other text, where an
  object quoted from the pull request could pass for the answer. An answer
  that does not fit is asked for again in the same session, twice at most;
  the turn limit counts the run's steps, not those of asking again.
  OpenCode's own `json_schema` format is not used: in 1.19.3 it forced a
  tool call on every step, which some of Go's DeepSeek V4.1 Flash servers
  refused in thinking mode. The turn count, cost and tokens come from the
  run's `step_start` and `step_finish` events.
- Go turns a request away when the model's servers are full: "Upstream
  request failed: [ttft_admission_refused] the cell is at capacity; retry
  shortly (after 16 s)". v1.19.3 retried a request whose error it counted as
  retryable five times, with about a minute of waiting in all (its session
  retry policy, read 2026-10-28; replayed against the then-pinned CLI on
  2026-10-29, its last retry failed 71 seconds after the first request);
  v2 retries up to 10 times on a 2–10 s jittered schedule, about 84 s
  (`packages/core/src/model-retry.ts` at v2.5.1, read 2026-12-24). On
  2026-10-28, with ten runs started within a minute, four scans and
  a triage still ended on that refusal, each about 85 seconds after its
  request. On 2026-10-29 a burst of ten runs, started within a minute in
  five repositories, was refused for about nine minutes, and re-runs with
  only two or three runs going were refused for five minutes in one
  repository and not at all in others. Go's documentation (read
  2026-10-29) says nothing about whether that capacity is the account's or
  shared, so pull requests opened one at a time may be refused less, and
  may not. After a refusal the run carries on in the same session, told
  why, after a wait of 60, 120 and then 180 seconds for each refusal in a
  row (v2's `retryAfterMs`, or the seconds the refusal message names when
  they are more, an hour at most). A refusal after
  a step was served starts the row again, so a long run that makes
  progress between refusals is not ended by them. The run carries on
  while the wait fits in the job's time budget. The scan counts from its
  job's first step. The review counts from after settings and before
  checkout and CLI installation. Triage counts from inside the OpenCode
  model step. Each workflow sets aside five minutes for the steps after
  the model step. If the wait does not fit, a warning explains why the
  step fails.
  The refused step is left out of what the model is sent next, and the
  steps before it stay.
  - All three carry on in a new CLI process with `--session <id>`, with the
    steps the run has left (for the review and triage). The review's and
    triage's MCP server reads what the run has posted from a file the first
    one wrote (`STATE_FILE`, under the runner's temporary directory): it is
    replaced whole, so a kill cannot leave it cut short, and one that
    cannot be read is treated as closed (text and log withheld) and says
    so. The run's one report or comment and its limits on inline comments
    and issues hold across each new process.
  - With v1.19.3's own retries, three refusals in a row added about ten
    minutes to a step when each came as fast as those did. The time
    limit the carry-on keeps to is the job's (`KIT_REVIEW_TIMEOUT_MINUTES`,
    `KIT_SECURITY_TIMEOUT_MINUTES`, `KIT_TRIAGE_TIMEOUT_MINUTES`); the
    scan and verification share one budget, including setup, from the
    scan job's first step. Raise it to let a run outlast a longer
    spell: at the defaults, refusals that each take about 85 s are
    outlasted for about seven minutes in a triage (15 minutes) and about
    twenty in a review or a scan (30 minutes). A run's own work can still
    use up the limit, and a job that runs out of time fails on it.
  - OpenCode prints its log (`--print-logs`) on the CLI's stderr, where
    each retry is a `stream error` line. A run that ends in error prints
    the last 50 lines, with workflow commands stopped. (In 1.19.3 the log
    file lacked its last lines when the CLI exited; the stderr is read
    now.)
- Other errors that a wait can fix carry the run on the same way: an
  overload or a server error (5xx, or Go's "The inference service is
  overloaded. Please try again later."), a dropped connection and a rate
  limit (429), as the workflow's classifier names them ([When a model run
  fails](#when-a-model-run-fails)). The CLI has already retried such a
  request itself (1.19.3 for about a minute; v2 for up to about 84 seconds),
  so the run carries on in the same session, told why, after a wait of 60,
  120 and then 180 seconds, on a
  row of its own that a served step starts again (the count does not
  start again): at most three carry-ons after the first attempt in a step,
  each on the row's next wait, and only while the wait fits the same time limit and reserve as the capacity
  carry-on. When the third carry-on fails too, or once a wait no longer
  fits, the step fails. A refused key, no credit, an unknown model and any error
  the classifier does not know fail at once. The capacity carry-on itself
  is unchanged, but for one case: in the review and triage, neither
  carry-on goes on once the MCP server has closed the run on a private
  repository name; the run fails as a closed run does, its text and log
  withheld. (The scan and its verification run no MCP server.)
- A review run that ends cleanly (no error, its last step stopped on its
  own, within the step limit) without having posted its report is asked
  for it once more, in the same session, with the steps it has left. The
  MCP server's state file (`STATE_FILE`) says whether a report was posted.
  A run whose steps reach `KIT_REVIEW_MAX_TURNS` fails, so of the N steps
  left the ask may use N - 1: the message says it has N - 3 steps to read,
  then one to post the report and one to end the run, and that a run
  using all N fails; it also gives about how many minutes are left. It
  does not ask for a hurried report: it says to post the report if the
  review is complete; otherwise to finish the review first; and, only if
  the steps or time left do not allow that, to post a report that lists
  what was not read under *Limits* and uses the [incomplete review
  verdict](#the-verdict-check). The retry prompt runs once at most, with
  three or more steps left (with three, it has none to read and can
  only post); and only while the review job's time limit less the same
  five-minute reserve as the carry-on has time left (a warning says when
  either is short). The ask runs under `timeout` for that time, so it
  uses little of the reserve: only `timeout`'s 10-second grace before it
  kills the CLI, and the CLI's shutdown. An ask stopped there fails the
  step on the *time budget* class; one killed before its time ran out
  (out of memory, say) fails on the classifier's class. A run whose report the server refused as stale (the pull request
  changed during the review; the run ends superseded), a run closed on a
  private repository name, and a run without a state file (a run that
  never called `pr` or a posting tool, or a server from before the file)
  are not asked. Asked again, a run that ends in error or reaches the step
  limit fails the step as the first run would; one still without a report
  fails at *Fail when no review report was posted*, as before. The log
  prints the ask's own steps, cost and tokens after the run's, headed
  `asked again:`. Triage and the scan are not asked again. Neither is the
  review on Claude Code, which runs with `--no-session-persistence` and so
  keeps no session to resume: a run there that ends without its report
  fails at the report check.
- The review's prompt says it runs in OpenCode's CLI, so the report's
  *Reviewer* line names OpenCode. Later rounds recognise reports from
  Claude Code, OpenCode and OpenAI Responses.
- The run log's `cost_usd (Go prices)` and `tokens` lines are OpenCode's
  own figures. On OpenCode Go with 2.5.1 the cost is `0` within Go's
  limits: Go reports what it charged to the balance, which is 0 there
  ([its API's cost fields](https://github.com/anomalyco/opencode/blob/v2.5.1/services/site/src/docs/content/console/api/inference.mdx#cost)),
  and OpenCode takes a reported cost over its own price list
  ([source](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/usage.ts);
  both read, and a live run made, on 2026-12-27). The `tokens` line is accurate; work out
  the cost from it at the model's prices on Go's page.
- OpenCode v2 uses its own plugin pipeline and the v1 `@opencode-ai/plugin`
  background install that [#153](https://github.com/bydradev/gh-agent-kit/issues/153)
  worked around is not in the v2 binary. The isolated empty home and
  `OPENCODE_DISABLE_PROJECT_CONFIG` load no external plugin, and the kit no
  longer writes the v1 lockfile seed. The checkout's OpenCode configuration
  is still removed before the CLI runs, as above.

Measured on 2026-10-28, in Go's peak hours, on DeepSeek V4.1 Flash with no
effort setting and the pinned releases, for kit pull request 23 (two
changed files):

| Run | Claude Code on Go | OpenCode's CLI on Go |
| --- | --- | --- |
| Review | No verdict at the 30-minute limit, on GitHub's runner and locally | 7 minutes 10 seconds, 27 steps, 47,607 reasoning tokens (median 790 a step), $0.054, run locally through the workflow's own step |
| Scan | 3 minutes 41 seconds, 22 turns, 30,546 output tokens, on GitHub's runner | 87 seconds, 8 steps, 2,975 reasoning tokens, $0.007, run locally the way the workflow's step runs it |

Just after peak that day, at 10:08 UTC, the review in Claude Code on
GitHub's runner reached a verdict in 27 minutes 48 seconds. Rerun locally
on 2026-11-01, off-peak, it took 5 minutes 51 seconds in Claude Code and 3
minutes 53 seconds in OpenCode's CLI, both with a verdict ([the 2026-11-01
report](reports/2026-11-01-review-runner-endpoints.md)).

A scan of a larger change (nine files, 58 KB of diff) took 11 minutes in
OpenCode's CLI (23 steps, $0.053), 3.7 minutes of it one step that Go was
slow to answer.

## What each run may do

### Reads and writes

In the review and triage runs the model has no shell, no file-writing
tool, no network tool and no subagent, and reads files only inside the
checkout, outside `.git`. On the Claude Code runner the review, the scan
and triage also deny the tools that start other agents or work past the
run. `Agent` (and its older name `Task`), `Workflow` and `Skill` can start
subagents, whose turns `--max-turns` does not count, so with them the turn
limit would not bound a run; `SendMessage` and `TaskStop` message or stop
those agents and background tasks. `ScheduleWakeup`, `CronCreate`,
`CronDelete` and `RemoteTrigger` schedule or cancel work. `EnterWorktree`
creates a worktree and branch or switches into an existing one, and
`ExitWorktree` leaves it and can remove it, so both change the checkout.
`Monitor` runs a command, which `--restricted` should already remove.
`PushNotification`, `Artifact`, `SendUserFile` and `ShareOnboardingGuide`
send something out of the run. Read-only tools such as
`CronList`, `ListAgents` and `ToolSearch` stay. The names were read from
the pinned 2.1.352 binary and Claude Code's
[tools reference](https://code.claude.com/docs/en/tools-reference) on
2026-12-24. OpenCode's deny-all permissions leave its own subagent tool
out. Models make their GitHub reads and writes through the MCP server in
`.github/scripts/mcp-server.mjs`, which runs from a root-owned copy
outside the checkout, holds the job token in its own environment only, and
offers named tools:

| Run | Reads | Writes |
| --- | --- | --- |
| Review | The pull request, its conversation, reviews, inline comments, checks, files, diffs, commits (a base commit an earlier report recorded is fetched by sha when the checkout no longer has it); issues of this repository and their comments (one the body closes in another repository is not read); a comment, review or issue by an author without write access, other than a GitHub App, or an issue `github-actions[bot]` opened that the operator has not vouched for, is listed with its text withheld | Inline review comments on the reviewed head (at most 40), one report comment, and backlog issues for non-security findings outside the pull request's scope (at most 5, one per finding, in the Task form's layout and labelled `needs-operator`); a security-relevant finding outside the pull request's scope is not posted; the report carries only a generic notice for the operator. All refused once the pull request changes under the run (closed, back in draft, retargeted, a new head, or a base move that changes its diff); the server, not the model, writes the report's reviewed lines, and the workflow, not the model, then sets the verdict check |
| Triage (one issue) | The issue, its comments, other issues and pull requests, repository metadata; a comment on the issue, another issue, or the title of an issue or pull request it lists, by an author without write access, other than a GitHub App, or an issue `github-actions[bot]` opened that the operator has not vouched for, is listed with its text withheld, and a pull request by such an author never counts as closing the issue | Named label moves on that issue (never `agent:approved` or `requested`), one comment |
| Sweep | GitHub issue state, labels, last activity and author permissions, plus stale claim warning comments where applicable | One `issue-triage` dispatch per queued issue on the current branch, started by the separate `dispatch` job after checking each issue's state again |
| Scan and verification | The checkout, the base's rules in it, and the diff, file list and (for the verification) candidate findings the workflow wrote to a directory of its own; no GitHub access | Nothing: each run answers with structured output, which the workflow checks and then posts as at most 30 inline comments on the scanned head and one record comment |

### Sweep

The weekly schedule and a manual `issue-triage` dispatch with the issue
input empty both prepare a queue without a checkout, provider key or
model call. The workflow lists open issues with `needs-triage`, without a
state label, or with an `in-progress` claim idle for at least seven days.
It excludes pull requests and issues by bots or authors without write
access. It queues each eligible number once, checking live state and
skipping stale claims the bot has already warned about. API failures
fail the queueing step. Previously checked entries can still proceed.

The separate dispatch job rechecks each queued issue before starting
its run. It alone has `actions: write` within `issue-triage`. A sweep
cancelled before the dispatch job starts launches no numbered runs. Each
numbered run uses the configured provider and its key. If dispatch fails
for some issues, the job names them.

Before retrying any sweep, including after a queueing API failure, check
which eligible issues already have active numbered triage runs. A repeat
sweep or dispatch can cancel those runs. If any are active, wait for them
to finish or dispatch only the remaining eligible issues without an active
run using
`gh workflow run issue-triage.yml --repo <owner/repo> --ref <branch> -f issue=<n>`.
If none are active, start a fresh sweep.

After the upgrade reaches the default branch, an older workflow ref that
uses OpenAI for a sweep loads the upgraded runner, which rejects the
retired sweep mode. Use a ref with the updated workflow for new sweeps.
Numbered OpenAI triage still accepts the legacy queue variables and must
meet the [OpenAI triage turn minimum](#hosted-openai).

### Issues the reviewer files

The `github-pr-review` skill requires explicit standing operator permission
in the trusted base's `AGENTS.md` under *Project specifics* to file unrelated,
non-security findings. Without it the reviewer notes them in the report.
To retain filing on upgrade, record that permission there for the automated
reviewer. This is a rule for the reviewer. It does not change workflow
permissions or disable the server's `file_issue` tool. The PR updating the
skill is reviewed under the base's previous rules.

For an unrelated security matter, the automated reviewer has no private
channel. It posts only a generic operator notice, even with filing authority.

An agent working privately with the operator follows
[`github-issue-file`](../.agents/skills/github-issue-file/SKILL.md).
It checks `SECURITY.md` on the trusted base first, then other guidance
there if the policy is absent. It asks the operator privately if the
route is unclear, inconsistent or unavailable. It sends a private report
only at the operator's request.

An issue the reviewer files is opened by `github-actions[bot]`. The
triage workflow needs an issue's author to have write access before a
model reads its text, and the bot has none, so the issue waits under
`needs-operator` for the operator. Read it, then add `needs-triage` to have
it planned, or close it. Adding `needs-triage` vouches for the text as it
stands: the workflow then checks the access of whoever added the label in
the author's place, and triage plans the issue like any other, after
which an agent can take it once you apply `agent:approved`. Nothing else
triages it: not its opening, a reopen or another label, and the weekly
sweep leaves bot-authored issues out. A run, a dispatch by hand
(`gh workflow run issue-triage.yml -f issue=<n>`) included, triages it only
while it carries a `needs-triage` added, by someone with write access,
after its last edit, retitle and reopen; otherwise the run ends with a
notice saying so. An edit, which the Moderate role can make without write
access, also starts a run, only to cancel a triage in flight; until it
does, the server shows the model the issue's title and body only while
they match the text the gate checked, so text nobody vouched for is never
read. After an edit, add `needs-triage` again (remove it first if it
is still there). Issues other bots open are still left alone.

The same vouch governs the other reads of such an issue: triage's
`read_issue` and `search` on a run for another issue, and the reviewer's
`issue` tool, show its title and body only while it has a `needs-triage`
added by someone with write access after its last edit, retitle and
reopen and still on it, or, once the triage bot has answered and removed
it, while the issue carries `triaged` and the bot's latest triage comment
is a plan posted after that change. Otherwise they list it with its text withheld and the
reason, as for an author without write access. So the reviewer can check
a pull request against such an issue's criteria only once you vouched for
it.

Its text is the reviewer's, written after reading the pull request's
conversation. A comment by an author without write access reaches the
reviewer with its text withheld, but a GitHub App's comment, or one by
anyone with write access, can still shape it. The server opens it with a
fixed line naming the pull request and the finding, strips HTML comments
from the reviewer's text and escapes headings in every form GitHub renders
(`#`, also after a quote or list marker, a `---` or `===` underline, and
`<h1>` to `<h6>`), so the text cannot pose as the form or another finding's
issue, and keeps a `@mention` from notifying anyone, as in everything the
model posts ([Other guards](#other-guards)). Check the finding against the
code yourself before you mark the issue
`agent:approved`.

### The security scan

The security scan needs no MCP server. In each run, the workflow writes the pull
request's diff (`git diff` with the base's `.gitattributes`, so a head that
marks its own files `-diff` cannot hide their content) and changed-file list
to a directory outside the checkout, and the model reads those and the
checkout with `Read`, `Grep` and `Glob` only, with reads outside the two
places, and in `.git`, `/proc` and `/dev`, denied (in OpenCode's CLI, by
its permissions and by moving `.git` out of the checkout for the two
runs: [OpenCode CLI](#opencode-cli)). It never sees a GitHub
token, the pull request's conversation or its title and body. Its answer is
structured output against a schema the workflow wrote. A second run in a
fresh session judges each candidate against the code, and only the
candidates it keeps (or gives no verdict on, marked unverified) are posted.
On OpenAI the runner also checks complete reads of the phase inputs and
the count of reviewed text changes. Verification must cover every candidate
exactly once. An incomplete answer fails the step.
The workflow posts findings on the job token, every field the model wrote shown
as plain text, so a finding cannot mention anyone, link, or add markup. On
a public repository that ships a public-content check, a finding the check
finds something in is withheld instead, and so is the model's text in the
run's log ([Public repository content](#public-repository-content)).

Before the scan, every `CLAUDE.md` and `CLAUDE.local.md` in the checkout is
removed, so Claude Code loads no project memory (and no file a `CLAUDE.md`
imports) from the head, and the skill has the scanner read the base's
`AGENTS.md` files itself, which the job restores in the checkout with the
scan skill, `review-guidelines` and any instructions file (the base's
`.gitattributes` apply to the restored files, not the pull request's);
every symlink is removed too, so a link the head
commits cannot lead the model's reads to a runner file; the change to the
link is still in the diff. The scan treats
[repository review skills](#repository-review-skills) as pull request
content.

Dependency files get no special handling: a changed manifest or lockfile
is read in the diff like any other text file, so a secret or a new install
script in one is checked like any other change. The scanner has no network
and the workflow installs none of the repository's dependencies, so it
cannot look up advisories or read a new package's code. The skill leaves
outdated and known-vulnerable versions to a dependency scanner such as
Dependabot, unless the change adds a dependency fetched without a pin (a
download or action without a commit or a checksum, for one). Dependabot's
own pull requests are neither scanned nor reviewed. A lockfile large
enough to take a pull request past the size limits fails the scan rather
than being read in part, and one the base's `.gitattributes` marks `-diff`
or binary passes unread, as below.

The scanner reads text diffs only: a changed file git shows without one,
with the base's attributes (a binary, for one), passes unread, and the
record names it as not inspected, with a warning in the run's log, so a
green `security-scan` check covers the text diff and the record says what it
left out.

While the scan or its verification runs, its step prints one progress line
a minute to the job's log, as it goes, so the lines are there even when the
job's time limit (`KIT_SECURITY_TIMEOUT_MINUTES`) cancels the run:

```text
progress: phase=scan source=opencode wrapper=running elapsed=600s total=600s turns=14 since_event=0s model_progress=yes retries=0 retry_wait=0s cli_state=busy cli_attempt=0 cli_attempt_max=0
```

- `phase` is `scan` or `verification`; `elapsed` counts from the start of
  that step's run and `total` from the job's first step, before setup and CLI installation.
  Between the two, *Collect the scan's candidate findings* prints
  `progress: phase=verification transition=from-scan candidates=<n>
  total=<n>s|unknown`, or `phase=complete` when there is nothing to verify.
- `wrapper` is `running` while the model runs and `waiting` while the
  workflow waits to retry; a line at all says the step is still running.
- On OpenCode, `turns` counts completed model steps (`step_finish` events),
  `since_event` the seconds since the run's event file last changed, and
  `model_progress` whether it changed since the line before. The event
  stream writes `step_start`, `step_finish`, text, tool and retry events.
  Text events can show `model_progress=yes` and reset `since_event` while
  `turns` stays flat. A long block with no event or a hung stream shows
  `model_progress=no` and a growing `since_event`. The watchdog uses
  completed steps, so it can restart a pass while text events still arrive.
- `retries` and `retry_wait` are the workflow's own retries and their
  waits in all (a carry-on on OpenCode, the rerun on Claude Code).
- `cli_state`, `cli_attempt` and `cli_attempt_max` are OpenCode's own
  retry state, read from its run's event stream: `idle` before any event,
  `retry` with that retry's attempt while the latest state event is a
  `retry`, and `busy` once a later step, text, tool or error event arrives.
  Only the attempt number is read, never a retry's message.
  `cli_attempt_max` is the highest attempt seen at a progress line, so a
  retry that was followed by another event before the line was sampled is
  not seen.
- Hosted Claude Code streams held output for the watchdog, counting
  completed top-level API messages (`message_stop`). The local Claude Code
  command still reads one final JSON result. OpenAI counts completed
  Responses API turns. Before the first completion, `turns` is `unknown`
  on Claude Code and `0` once OpenAI publishes its counter. For both,
  `since_event` and `model_progress` stay `unknown` until a completion
  and then follow the count. The three `cli_` fields are `unknown`.
  On OpenAI, wrapper state, retries and wait time are `unknown` because
  the runner handles provider retries internally.
- When the event file cannot be read, `turns`, `since_event`,
  `model_progress`, `cli_state` and `cli_attempt` read `unknown`;
  `cli_attempt_max` keeps the highest attempt seen at an earlier line, or
  `unknown` if none was seen.

The lines hold only these labels and numbers, never the prompt, the
model's text, a tool call, or the repository's content. On OpenCode, a
growing `since_event` means the CLI has stopped writing observable
events. On Claude Code and OpenAI it means no turn has completed, which
can also happen while a response is streaming. Rising `turns` show the
model is still completing steps. On OpenCode, lines that turn `unknown`
after earlier lines had values are a third case: with `cli_state=idle` a new
attempt has written no event yet, and with `cli_state=unknown` the event
file could not be read.

`KIT_SECURITY_STALL_MINUTES` bounds how long a hosted scan or verification
pass can spend running the model without a completed step. Text, reasoning,
tool and retry events alone do not reset the clock. A pass can run longer
than the stall limit while its completed step count keeps advancing.
Explicit workflow and bounded OpenAI runner backoff waits consume the
job budget and pause the model's stall clock.

On a stall, the workflow stops and reaps the CLI process group, including
OpenCode's standalone server, discards partial results and starts the
pass again with a fresh session. That starts the turn count over. The
restart needs time for one stall window and the existing 300-second
reserve. A scan restart also sets aside 191 seconds for candidate
verification, the median from seven successful OpenCode verification
steps in the [2026-10-21 to 2026-12-04 outcome baseline](current-work.md#outcome-baseline-2026-10-21-to-2026-12-04-2026-12-07).
The longest observed step took 356 seconds. The median provides a common
scheduling allowance across the hosted runners and leaves 109 seconds
for setup and restart overhead in a 30-minute job with two 10-minute
stall windows. The 10-minute default follows the
[#135 measurements](https://github.com/bydradev/gh-agent-kit/issues/135):
eight attempts hit the job limit during the first pass, successful scan jobs
took less than 20 minutes and four of five rerun scans finished in 90–378 seconds.

A second stall ends the scan with the usual incomplete-scan notice. When
time remains in the job, a second stall alone does not qualify for the
[hosted scan stand-in](../.github/gh-agent-kit/scan-stand-in.md).
The workflow reports `cause: time budget` when there is too little time
to restart or when the reporting margin ends an active pass. The margin
leaves one fifth of the configured time, up to one minute, to handle the
incomplete scan. It applies even if the stall limit is as long as the job
limit.
A successful restart produces the usual scan record. This applies to Claude Code,
OpenCode and OpenAI hosted scans. During adoption, an older trusted
default-branch OpenAI runner reports no turns, so its job time limit
continues to apply until the default branch has the new runner.

The scan's OpenCode rules default to deny and make only explicit
read-only exceptions. At the pinned v2.5.1, the
[permission evaluator](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/permission/policy.ts#L105-L135)
uses the last matching rule and falls back to asking only when none
matches. The [non-interactive CLI](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/src/run/noninteractive.ts#L94-L112)
also rejects permission requests unless started with its auto-approval
option, which the scan omits. Claude Code uses
[`--permission-prompts none`](https://code.claude.com/docs/en/cli-reference),
which denies prompts in unattended use. The configured CLIs therefore
settle tool permissions without waiting for someone to answer. These
sources were checked on 2026-12-30. The OpenCode model-list request has a
10-second HTTP timeout. The model pass runs in the standalone CLI under
the watchdog.

On OpenCode, the review, triage and scan runs give OpenCode Go 10 minutes
to send a model request's response headers (`headerTimeout: 600000`), not
1.19.3's 5. DeepSeek's API keeps a queued request open for up to 10 minutes
before inference starts; 1.19.3 drops it at 5 minutes and sends it again to
the back of the queue, and five such retries fill a 30-minute job without a
line of output. OpenCode made 10 minutes its own default for DeepSeek and
Gemini models after 1.19.3 (anomalyco/opencode#67243, read 2026-12-11).
The wait between streamed chunks uses v2's 15-minute default when
`chunkTimeout` is unset (`DEFAULT_CHUNK_TIMEOUT_MS = 900_000`;
`packages/core/src/provider.ts` at v2.5.1, read 2026-12-24), which v2's
source comment says providers such as DeepSeek asked for because a model
can stream nothing for minutes while it reasons. v1.19.3's was 5 minutes.
These are transport timeouts. The hosted scan watchdog can stop a pass
sooner if it has gone too long without completing a model step, even
if headers arrived on time or chunks are still arriving.
When an OpenCode pass is cancelled or the watchdog ends it without another
retry, the next step can print up to 50 stderr lines from the final
attempt with workflow commands disabled. On cancellation, if no model
attempt wrote stderr, the step can show the model-list server's setup
log instead. A watchdog failure requires a usable public-content checker.
When the base supplies a checker, the lines must pass it before they
appear. The log can show whether the request was waiting, retrying or
stalled.

### The local security scan

**Arrived from an older installed block?** Before using these instructions,
check `kit-manifest.txt` at the kit `ref` recorded in the target's
default-branch `.github/gh-agent-kit.lock`. If that revision predates
`.github/gh-agent-kit/scan-stand-in.md`, follow the installed rules and
*The local security scan* in `bydradev/gh-agent-kit`'s `docs/setup.md`
at that same revision. Only use a stand-in those rules allow.
If the manifest lists the procedure but it is missing from the target's
default branch, or the installation cannot be verified, no stand-in is
available. Report the gap. For OpenAI, the target's default branch must
carry the kit update that adds this path.

The [local pre-PR scan](#local-pre-pr-review-and-scan) sends bounded
committed evidence to the chosen runner and supports repeat rounds with
private reports. To reproduce the hosted scan with the base repository's
GitHub settings, use the trusted launcher prepared in the
[local review guide](#local-pre-pr-review-and-scan). From a prepared
checkout, supply the full base repository name, PR number and current
head SHA. Verify the repository name yourself. Its default branch supplies
the code that runs with your GitHub login and configured provider key.

```sh
"$node_bin" "$reviewer" scan --hosted --repo OWNER/REPO --pr 42 --head HEAD_SHA
```

Hosted mode uses `gh` to fetch `security-scan-local.mjs` from the base
repository's default branch and runs that copy outside the checkout.
Use plain `scan` for private pre-PR reports without `gh`. For a stand-in,
follow the [installed procedure](../.github/gh-agent-kit/scan-stand-in.md),
including its manual launch and separate `post` step. The direct
`security-scan-local.mjs` command also supports runs without a PR number.

The local command validates `KIT_SECURITY_STALL_MINUTES` along with shared
scan settings. The stall watchdog runs in the GitHub Actions workflow.

`.github/scripts/security-scan-local.mjs` runs the same scan from a local
checkout, outside GitHub Actions, on macOS or Linux. It needs Node (no
packages), git 2.41 or later (for `git --attr-source`, which Git 2.41.0's
release notes introduce, read 2026-12-07), `gh` and the configured
provider's key. Anthropic needs `ANTHROPIC_API_KEY` and the pinned Claude
Code CLI. OpenCode Go needs `OPENCODE_API_KEY` and the pinned CLI for its
runner. Use `--claude` or `--opencode` to name another path.
OpenAI needs `OPENAI_API_KEY` and uses the
[Responses API](#hosted-openai) with the configured model and effort.
Its file tools need Node with `path.matchesGlob`. Use Node 24 or later.
It needs no model CLI. For a stand-in, use the key the operator named
under *When it stands in* below. `gh` only reads until the separate
`post` step.

Run the command as the default branch's copy, written outside the
checkout. A pull request's head can change
`.github/scripts/security-scan-local.mjs`, and the copy in the checkout
would then run with your model key, your files and `gh`'s login. Its base
is no safer: anyone with write access can push a branch with their own
copy and open a pull request against it, so the launch never reads the
base's copy. From the checkout, with `OWNER/REPO` standing for the
base repository (the one the pull request is opened against, not the
head's fork) and `main` for its default branch. In Bash, substitute the
repository, default branch, PR number and full current head SHA. Supply
the operator-designated key only to the final `node` process.

```sh
set -o pipefail
scan=$(mktemp -d)/security-scan-local.mjs &&
  gh api --method GET "repos/OWNER/REPO/contents/.github/scripts/security-scan-local.mjs" \
    -f 'ref=main' --jq .content | base64 -d > "$scan" &&
  test -s "$scan" &&
  node "$scan" --pr 42 --head HEAD_SHA
```

To scan without a pull request, omit `--pr` and supply the base branch
and head with `--base main --head HEAD`. This produces a local result.

For a pull request, post the unedited result with the same trusted
launcher only after confirming it is eligible and satisfying the manual
checks under *When it stands in* below. Replace `RESULT_FILE` with the
result path and leave the model key out of the environment:

```sh
test -s "$scan" && node "$scan" post --result RESULT_FILE
```

The launch reads the default branch's copy from GitHub's API and runs none of the
repository's git: before the command starts, nothing has checked that
repository's git configuration, which can name programs git runs and the
place a fetch reads from. Name the repository in full, as above: `gh`
fills `{owner}/{repo}` in from the checkout's remotes, which runs git
there; with the repository named, `gh api` ran no git (checked with
`gh` 2.106.0 on 2026-12-08). The branch goes in as a field (`-f`),
which `gh` percent-encodes into the query, not into the URL itself, where
a `#`, `&`, `%` or `+` in a branch name, all of which git allows, would
change the request (the same check: a `#` was sent as `%23`). Keep the
field in single quotes, as above, writing a `'` in the name as `'\''`:
git allows `'`, `"`, `$` and backticks in a branch name too. The file
comes base64-encoded in the API's JSON answer and is decoded locally,
because `gh`'s output of the raw media type was not the file byte for
byte (the same check). The command then
fetches the base and the default branch itself, with the protections
below, and compares itself with the default branch. Set up Git
authentication and any required SSH host trust before launching the scan,
since its fetch runs without terminal prompts. The lines are chained so
that when one fails the rest do not run:
`node` on an empty file exits 0, which reads as no findings for the scan
and as posted for `post`. The command must be on the default branch: when
the API has no such file there, there is no local scan of that pull
request, and nothing to stand in for its hosted scan. A pull request whose
base is not the default branch has no stand-in either: the command scans
it, and the result says it cannot stand in.

The command compares itself with the default branch's copy and stops
(exit 3), saying how to launch it, when it is not that copy. `post` does
the same with the default branch's tip. For OpenAI, the command also
verifies the default-branch commit against GitHub and loads that commit's
`.github/scripts/openai-runner.mjs` outside the checkout. It records the
runner's SHA-256 and `post` verifies it against the trusted branch before
publication. The launcher's self-check catches accidentally launching a
checkout's or PR base's copy that includes the check. Establish trust
before launching any code on your machine. The default branch is trusted
as it stands. Branch protection can require review before changes reach it.

The `gh`, `base64`, `mktemp` and `node` in those lines are the ones your shell
finds, in the checkout, before the command starts: a relative or
in-repository `PATH` entry (`bin`, `node_modules/.bin`), a direnv
`.envrc`, or a `path:` version in mise or asdf would run the head's code
then, and nothing the command does afterwards undoes that; a base other
than the default branch could carry them too. Launch it from a working
tree with the default branch checked out, passing the pull request's head
as `--head <sha>`, or at least check `command -v gh base64 mktemp node`
first.

Without `--pr` it scans `HEAD` against the default branch, and `--base`
and `--head` choose others; with `--pr` the base is the pull request's.
`--no-fetch` skips fetching the base and the default branch from `origin`
(the checkout must already hold them), and a result from it cannot stand
in.
It follows the workflow step by step: it fetches the base from `origin`,
refuses a diff past the scan's limits (counted with the base's
`.gitattributes`), writes the head into a temporary
directory with no `.git`, removes every `CLAUDE.md` and `CLAUDE.local.md`,
every symlink and the Claude Code and OpenCode configuration the head
carries, restores every `AGENTS.md`, the scan and `review-guidelines`
skills and the instructions file from the base (removing an `AGENTS.md` or
instructions file the base lacks), and writes the diff and the file list
with the base's `.gitattributes`. Every git operation that makes the
checkout or those inputs runs in a temporary repository of the command's
own, which reads the user's objects through `objects/info/alternates` and
sees no configuration or attributes of the user's: no repository, global
or system configuration (so no smudge filter such as git-crypt's, no
`diff.noprefix` and no colour), an empty home and `XDG_CONFIG_HOME`, and
`core.attributesFile` set to the null device. The head's own in-tree
attributes apply as they do on a runner. The user's repository is only
read as an object store and fetched into; its worktree and index are
untouched. The model gets the workflow's prompt, schemas, turn limit and
tools (`Read`, `Grep` and `Glob` only), in an empty home and configuration
of its own (as on a runner: see *OpenCode CLI*), with no GitHub token and nothing of the user's environment but
the absolute `PATH` directories outside the scan's working directory and
the user's repository. The command finds the CLI, `git`, `gh` and
`python3` the same way: only in absolute `PATH` directories, by their real
path, and never in the repository (a `node_modules/.bin` or a direnv `bin`
there) or through a symlink into it; `--claude` or `--opencode` naming a
file in the repository is refused. `git` and `gh` themselves get that
filtered `PATH`, for the programs they start (`ssh`, a credential
helper), and the user's environment with all `ANTHROPIC_`, `OPENCODE_`,
`CLAUDE_CODE_`, `OPENAI_` and `CODEX_` variables removed. The GitHub
tokens stay, as `gh` and a credential helper for the fetch may need them. Every
`git` the command runs, in the user's repository or its own, runs with
the hooks folder and the file-system monitor turned off (`-c
core.hooksPath=` the null device, `-c core.fsmonitor=false`, passed to
`git` and `gh` through `GIT_CONFIG_COUNT` as well, for the `git` that `gh`
runs). The command
reads the repository's git configuration once, after checking git's
version and before `git` fetches or reads anything else (neither that
read nor the `rev-parse` before it runs a hook), and turns off each hook
it defines (`hook.<name>.command`, which git runs from 2.54.0 on, as
its release notes say, read 2026-12-08) for
every later `git` and `gh`, with `hook.<name>.enabled` set to `false`
through `GIT_CONFIG_COUNT`, after any configuration your environment
already passes that way. So no hook runs, from a folder or from the
configuration. In the same read, the command stops (exit 3), naming the
file, when the configuration includes a file in the working tree
(`include.path` or `includeIf.<condition>.path`, whatever the condition),
outside its `.git` directory, or reads one there: the head's checkout
writes that file, and it could set what the fetch runs. A name counts by
where it is written, so a link in the working tree to a file in `.git`
is refused too. Other programs the user's own configuration names, such
as `core.sshCommand` or a credential helper, still run during the fetch.
The command does not check where they are. The fetch runs without a
controlling terminal on macOS and Linux so the scanner can stop Git and
its transport helpers together. Use an SSH agent with the key loaded or
a Git credential helper with credentials already available. If the
remote's SSH host key needs verification, verify and register it before
launching the scan using trusted SSH tools outside the reviewed checkout. The CLI's
version check runs in the scan's own home, not in the checkout. Before it runs
any program, the command rules out the directory
it runs in and the checkout around it, found on the disk alone: the
nearest directory above holding `.git` and, when that `.git` is a file (a
linked worktree or a submodule), the main worktree or superproject its
`gitdir` lies in. Directories are compared as the disk names them, links
resolved and, on a disk that folds case (macOS), in the case the disk
keeps, so another spelling of the repository's path is the repository.
The model's `PATH` is filtered by directory, not by file: a directory
outside the repository that holds links to programs inside it stays on
the model's `PATH`. The local OpenCode client sets no per-request timeout
on its model-list request. A fresh verification run follows when the scan
has candidates, and the answers are checked and applied as the workflow
applies them. OpenAI uses the
same scan prompts, schemas and restricted file tools through the Responses
runner. Verification starts a new conversation. The key goes to the
Responses runner only. A model run that fails reports a failure class after
`cause:` and suppresses raw provider output. See [When a model run
fails](#when-a-model-run-fails). For the
CLI runners the local command uses a tested copy of the workflow's
classifier. On OpenCode a capacity refusal, an
overload or server error, a dropped connection or a rate limit carries the
run on in the same session with the same waits (60, 120, then 180 s, the
row starting again after a served step) and, for the passing errors, the
same limit of three; on Claude Code a run that ended in error within its
first turn on one of those runs once more a minute later. A scan that
completes after a carry-on or a rerun is like any other; a scan whose model
run still fails did not complete (exit 3) and cannot stand in. For OpenAI,
`KIT_SECURITY_TIMEOUT_MINUTES` applies separately to the scan and to
verification, if needed. Each phase stops with *time budget* at its deadline.
Local Claude Code and OpenCode have no overall runtime deadline. On
OpenCode, `KIT_SECURITY_TIMEOUT_MINUTES` still bounds the retry waits. A wait
that no longer fits stops the run with *time budget*.
Claude Code's `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which the workflow sets,
needs `bubblewrap` (and `socat`) on Linux, as *Install subprocess
isolation dependencies* in the workflow says. If interrupted while
discovering or downloading the scanner from GitHub, `review-local.mjs scan
--hosted` removes its working files and exits 130 for `SIGINT` or 143 for
`SIGTERM`, without starting the scanner or writing a result. The same
exit codes and absence of a result apply during the short startup
interval before the scanner installs its signal handlers. After those
handlers are active, either interrupt stops the CLI or an in-progress
GitHub request or Git fetch, including Git's transport helpers on macOS
and Linux. The scanner removes its working files, records an incomplete
result when it has an output path and exits 3. Each `gh` request has a 30-second deadline,
and each Git fetch has a five-minute deadline. These deadlines apply to
the scan. See the posting procedure below for interrupts during `post`.
The scanner refuses a shallow clone, which lacks the
history the diff and the merge bases need, and says to fetch the full
history. Its working files go in `$XDG_RUNTIME_DIR`, a directory of the
user's own, when that is set, and otherwise in the system's temporary
directory (`TMPDIR`). `XDG_RUNTIME_DIR` takes precedence, so `TMPDIR` has
no effect while it is set, and it is often a small `tmpfs`: a large
checkout can run out of space there. The error then says so; set
`XDG_RUNTIME_DIR` to a directory with room, or unset it. When the home
folder itself holds agent instructions, the advice says to choose a
directory outside it, since a directory under home has them above.

Where a Mac differs from a runner, the command is stricter, and says so:

- **Names the disk folds.** A runner's disk is case-sensitive, so a head's
  `claude.md`, `Agents.md` or `AGENTſ.md` (with a long s) is a file Claude
  Code does not load there. A Mac's disk is usually not: APFS folds case,
  and more (`ſ` to `s`, `ﬆ` to `st`, and the NFC and NFD forms of a name),
  so there it is the file Claude Code loads. The command removes each name
  in two layers. It removes, by exact path, every name the workflow removes
  (`.claude`, `.mcp.json`, the OpenCode configuration and the rest, the
  instructions file the base lacks, and the rule files the base owns before
  writing the base's copies) and every `AGENTS.md`, `CLAUDE.md`,
  `CLAUDE.local.md` and `.claude` in every directory but an `AGENTS.md` the
  base owns, so whatever the disk folds to one of them goes. It also
  compares names folded as NFD, then lower, upper and lower case, then NFD
  again, for a disk that does not fold. On 2026-12-07 (macOS 27.2) that
  matched APFS for every code point from U+0080 to U+2FFFF that APFS
  matches to an ASCII letter, digit, `.`, `-`, `_` or pair of letters. Fullwidth letters (`ＣＬＡＵＤＥ.md`) are folded by
  neither APFS nor the command, and stay. Then it checks the result before
  any CLI starts: at each of those paths, by exact path and by folded name,
  the checkout must hold the base's file byte for byte where the base owns
  it and nothing otherwise, or the scan stops (exit 3) naming the path. The
  hosted scan leaves such a variant in the checkout; the command removes
  it, prints it and lists it in the result's `case_variants_removed`. The
  hosted scan also keeps every `.claude` directory below the top level, in
  any case; the command removes those too, prints them apart and lists
  them in `nested_claude_removed`. The comment names both lists. The
  change is still in the diff the model reads.
- **Directories above the checkout.** Claude Code loads `CLAUDE.md` and
  `CLAUDE.local.md` from its working directory and every directory above
  it, and `AGENTS.md` and `.claude/AGENTS.md` from the same directories
  (Claude Code's memory docs, code.claude.com/docs/en/memory, read
  2026-12-07). The command refuses to run (exit 3), naming the path, when
  a directory above its working directory holds a `CLAUDE.md`,
  `CLAUDE.local.md`, `AGENTS.md` or `.claude` directory, by its exact name
  or a folded one, and checks again after each CLI run: one that appeared
  while the CLI ran (another user, in a shared `/tmp`) means the scan did
  not complete. Set `XDG_RUNTIME_DIR` or `TMPDIR` to a directory of your
  own with none above it, and outside the home folder when the home
  folder itself holds one. The check after the run cannot see a file put
  above the checkout and removed again while the CLI ran; only a directory
  of your own rules that out. Whether Claude Code itself matches those names
  in another case is not documented, so the command assumes it may.
- **Managed configuration.** Claude Code reads managed settings from
  `managed-settings.json`, a `managed-settings.d` directory and
  `managed-mcp.json` in `/Library/Application Support/ClaudeCode/` on
  macOS and `/etc/claude-code/` on Linux (code.claude.com/docs/en/managed-settings,
  "File-based", read 2026-12-07), and a managed `CLAUDE.md` from the same
  directory (the memory docs, same date); an empty home and
  `CLAUDE_CONFIG_DIR` do not move them. When one of them exists, the
  command warns and the result cannot stand in. It does not see managed
  settings delivered by a macOS configuration profile or from the claude.ai
  console: that is a gap, not a check. OpenCode v2 reads a system
  configuration directory (`/Library/Application Support/opencode` on
  macOS, `/etc/opencode` on Linux, `C:\ProgramData\opencode` on Windows) and,
  on macOS, `/Library/Managed Preferences/<user>/ai.opencode.managed.plist`
  and `/Library/Managed Preferences/ai.opencode.managed.plist`
  (`packages/core/src/config/discovery.ts` at v2.5.1, read 2026-12-24);
  managed settings load after `OPENCODE_CONFIG_CONTENT`, so when one exists
  the command warns and the result cannot stand in.

The settings are the workflow's: `.github/gh-agent-kit.yml` from the
default branch (the one the API names; when `gh` cannot read the
repository, `origin/HEAD`'s, and the command warns which branch it used),
with the repository's variables (and, for an organization's repository,
organization variables shared with it) winning over it, checked as the
settings job checks them. A user's repository has no organization
variables, and GitHub answers that endpoint for one with HTTP 422, so the
command does not ask it. Reading variables needs collaborator access
(GitHub's REST docs, "REST API endpoints for GitHub Actions variables", and
the variables reference on precedence, read 2026-12-07); when they cannot
be read, the file's values apply and the result cannot stand in. Both
fallbacks apply to completed reads that report unavailable data, including
denied access. If a `gh` request reaches its 30-second deadline, the scan
ends incomplete and exits 3. This prevents a stalled settings read from
silently changing the provider.
`--provider`, `--runner`, `--model`, `--effort` and `--max-turns` override
them. For CLI runners, the command requires the version pinned in the
base's `security-scan.yml` and, where the kit holds a checksum for the
platform (the pins are
linux-x64 builds, so only on linux-x64), the build's SHA-256; another
version or build needs `--allow-unpinned`.

It prints the findings and writes a JSON result file (`--out`, or one in
the system's temporary directory that it names), readable by the user
alone, and exits 0 for no findings, 2 for findings and 3 for a scan that
did not complete (any other status also means it did not complete).
Nothing it prints or posts carries a control character: what the head, the
model and the CLIs write (their stderr included)
reaches the terminal with each control character replaced by a space, and
the comment's JSON escapes them. The result is
**eligible to stand in** only when nothing set it apart from the hosted
scan: a pull request given with `--pr`, open, whose head and base are the
ones scanned, and one the hosted scan would run for (not a draft, its head
in this repository, not a dependabot or release-please pull request, and
its author with write access); the base fetched, and either the pull
request's base commit
or one with the same merge base with the head; the base the default
branch; the repository `origin`'s
(`--repo` naming another counts as an override); the settings read with
the variables and not overridden; and `KIT_SECURITY_SCAN` on. CLI runners
also require the pinned CLI, its checksum where one is held and no
managed configuration for that runner on the machine. OpenAI requires the
verified default-branch Responses runner. The result lists the reasons
it is ineligible.

`post` reads a completed result, checks its fields before any reaches an
API path, and checks it against the repository and the pull request: the
pull request must be open, and its head and base branch still the ones
scanned; when
the base branch has moved since, it must not have moved the merge base
with the head (the hosted *Record the completed scan* step's rule); and
the SHA-256 of the diff between the result's base and head, worked out
again from the repository, must be the result's. Before any of that, and
before it prints a launch line, it checks what it trusts against the
repository rather than the result: the result's repository must be
`origin`'s and its default branch the one GitHub names, `origin/<default
branch>` here must be at the commit GitHub has for it (fetch it first
otherwise), and the command must be the copy at that commit, the branch
as it stands. A result whose base is not the default branch is labelled
not eligible, whatever reasons it records. Those are all it can verify:
the rest of the result (the other reasons it is or is not eligible, the
settings, the CLI and the findings) is reported by the person who ran it,
and the comment says so. It works eligibility out from the reasons the
result records, not from its `eligible` field. When the default branch's
copy has changed since the scan, it says to scan again with the current
copy (and to fetch first when the local ref still holds the scan's), not
only that this is not the scan's. It
posts one comment marked as a local scan, saying whether it is eligible (if
the hosted scan twice failed to complete on this head) and carrying the
head and base commits, the SHA-256 of the scanned diff, the kit's lock ref
and the command's SHA-256, the CLI version and checksum or the OpenAI
runner's SHA-256, the model and effort, the findings and the structured
result. It runs the public-content check at the default branch's tip on
the comment first
(the hosted scan runs the base's, on a runner that holds none of your
credentials; here it would run on your machine, so never the base's), as
the hosted scan does for its findings, and posts nothing when the check refuses it or cannot run: the
check runs with `PATH` and, only if you set it in your environment, the
`PRIVATE_REPO_NAMES` the hosted scan takes from a secret, so supply it
locally when the repository's check reads it. A result too long for one
comment has each text field of its findings, at any depth, cut to 1,500
characters, and the comment says so; the full text stays in the result
file. An interrupt or a `gh` failure while it posts may come after GitHub
took the comment, so it says to check the pull request for the comment
before posting again. `--dry-run` prints the comment without posting. It writes no check run, never edits the hosted
scan's record comment, and leaves the `security-scan` check red.

**When it stands in.** Follow the [installed stand-in
procedure](../.github/gh-agent-kit/scan-stand-in.md) from the target's
default branch. Check each attempt against its own scan job annotations.
Follow the procedure's operator and provider requirements, trusted launch,
posting and reporting steps. Before invoking `post`, manually verify both
qualifying failures against the current head and confirm the operator
named the key for the configured provider.
The exception affects readiness reporting only. It never clears a check.

### Other guards

The workflows also:

- refuse an issue or pull request event whose author or actor lacks write
  access, and any bot actor (the sweep's own dispatches run on the job
  token and are exempt). Triage refuses an issue event as a skip: the run
  ends green with a notice naming the login and its access, before any
  checkout, install or model call, so an outside contributor's issue
  leaves no failed run. A dispatch by hand of an issue whose author lacks
  write access still fails, since someone asked for that run, and the
  sweep leaves such issues out;
- keep the reviewer from reading the text of a comment, review or inline
  comment, or of an issue the pull request closes, whose author lacks write
  access to the repository, since anyone who can read it can comment on a
  pull request or open an issue: the server lists such an item with its
  text withheld and the reason. GitHub Apps (Codex, the kit's own reports)
  count as trusted, since only the account's owner or a repository admin
  installs one on this repository. So does `github-actions[bot]`, which is
  every workflow here that posts with the job token, not one App someone
  chose, except for an issue it opened, whose text is shown only once the
  operator vouched for it ([Issues the reviewer
  files](#issues-the-reviewer-files)): a workflow that echoes an outside user's text (a greeting that
  quotes a first-time contributor's title, for one) should not post it
  with the job token. No tool reads another repository, where an App is
  anyone's and the token cannot check access: an issue the body closes
  there is named in the report as not read, its criteria not checkable,
  and so is one transferred there, which GitHub redirects to;
- keep the triage bot from reading the text of a comment on the issue it
  triages whose author lacks write access, by the same rule: the comment is
  listed with its text withheld and the reason. The bot's own plans are
  posted by `github-actions[bot]`, an App, and the operator's answers by an
  author with write access, so re-triage still reads both. The other issues
  and pull requests it reads for its duplicate check are screened the same
  way: another issue's title and body, and the title of each issue `search`
  or pull request `open_prs` lists, all of this repository (`search`
  refuses a `repo:`, `org:`, `user:` or `owner:` qualifier, and fails on a
  result from another repository), are withheld when their author lacks
  write access (a fork's pull request among them), or, for an issue
  `github-actions[bot]` opened, until the operator vouched for it, while
  the number,
  labels and author stay. Such a pull request never counts as closing the
  issue either, so a closing keyword in its body cannot hold off the
  stale-claim comment;
- notify no one from what the model writes: in the report, inline
  comments, filed issues and the triage comment, the server puts a
  zero-width space after every `@` (or `&#64;`, `&#x40;`, `&commat;`, or
  the first two without the semicolon), as Renovate does in the release
  notes it posts, so no `@login` or `@org/team` mention is linked and
  neither steered text nor a mistake pages anyone; the text reads the
  same. Addresses, inline code, code blocks, suggestion blocks and URLs
  get the space too, so a command or address copied from a comment, or a
  link whose path holds an `@` (an npm scope, say), may carry it, and a
  suggestion that holds an `@`, or a character reference for one, would
  commit it: `inline_comment` tells the model to describe such a change
  in words. The report's reviewed lines, which the server writes, get the
  space too, and the workflow drops the spaces on both sides before it
  compares the lines with the pull request. A reference to an issue in
  another repository (`owner/repo#n`) is still linked, and adds a
  "mentioned this" entry to that issue;
- run only on same-repository heads, never on forks, and skip Dependabot
  and Release Please pull requests;
- read the reviewer's and the scanner's skills, the review guidelines,
  the repository's review skills that `KIT_REVIEW_SKILLS` lists
  ([Repository review skills](#repository-review-skills)), every
  `AGENTS.md`, the scan's instructions file and the server from the
  base branch, so a pull request cannot change the instructions that
  review it. The review uses the pull request's copy of a missing skill
  or server, as it does on first install. Claude Code and OpenCode use
  the pull request's copy of a missing scan skill. Hosted OpenAI scanning
  requires `.agents/skills/github-security-scan/SKILL.md` as a regular
  file on the base branch, including on first install. The [hosted
  OpenAI runner](#hosted-openai) always comes from the default branch.
  An `AGENTS.md` or scan instructions file the base lacks is removed.
  Claude Code reviews run with `--restricted`, which loads no project
  memory, and as a second guard every `CLAUDE.md` and `CLAUDE.local.md` in
  the checkout is removed before the reviewer starts, so no file a `CLAUDE.md` imports is read
  from the head; every symlink is removed too, so a link the head commits
  cannot lead the reviewer's reads to a runner file;
- remove `.claude`, `.mcp.json` and similar executable configuration from
  the checkout, and run Claude Code with `--restricted` and
  `--strict-mcp-config`; on the `opencode` runner, remove the checkout's
  `.opencode`, `opencode.json` and `opencode.jsonc` too and give OpenCode's
  CLI its whole configuration inline ([OpenCode CLI](#opencode-cli));
- remove every symlink from triage's checkout on all runners,
  before the model starts. Triage checks out the branch it runs on, which
  takes write access to change, so this is defence in depth: a link there
  cannot lead the bot's reads to a runner file, such as the token file,
  and a run refuses to install its MCP server through a linked
  `.github`, `.github/scripts` or `mcp-server.mjs`, as the review does. A
  file committed as a symlink, such as an `AGENTS.md` linked to another
  file, is then unreadable to triage, as to the review and the scan, so
  commit the file itself;
- refuse pull requests a run could not read whole: at GitHub's diff limits
  (300 files or 20,000 lines), or lower limits the repository set, and when
  GitHub cut the diff or the checkout shows fewer changed files than the
  pull request reports, and for the scan when the checkout's own diff
  against the base, counted with the base's `.gitattributes` as the
  scanner's diff is written, is beyond those limits (files without a text
  diff are the exception above: passed unread and named in the record);
- fail the run when the model ended in error or posted no report, so a
  skipped review never shows as a green check, unless the pull request
  changed under the review and the run ended superseded ([The verdict
  check](#the-verdict-check));
- on a public repository that ships a public-content check, refuse any
  report, inline finding, filed issue or triage comment the check finds
  something in, and withhold any security scan finding or log text it
  finds something in ([Public repository content](#public-repository-content)).

### Public repository content

A repository can apply its own public-content policy to bot posts and
security scan findings and logs. The model has no shell to run a check
itself, so the MCP server runs it on every text it is about to post: the
review's report, each inline finding, each field of an issue the reviewer
files, and triage's comment; the scan's findings and log are checked by its
workflow, as the last item below says. Each text is checked as given and,
when it holds any, again without zero-width characters (U+200B to U+200D,
U+2060, U+FEFF), so none can hide a detail; the report is checked as the
model wrote it and as the server would post it. A text
the check finds something in is not posted; the model is told the line
and the kind of each finding, never the matched text, and rewords.

To turn it on, commit the check at `.github/scripts/public-content.mjs`
(run with Node) or `.github/scripts/check_public_content.py` (run with
`python3 -I`), as gh-agent-kit and gh-repo-bootstrapper do. The kit does
not ship either file. The check must take `--text=FILE`, exit 0 when the
text is clean and 1 when it finds something, and print each finding as
`::error title=Public repository content::<where>, line <n>: <kind>`;
the model is shown the line number and the kind when it is one of the
kinds the kit recognizes, and a generic kind otherwise. Any other
exit, an exit 1 without such a line, or a check that is configured but
missing refuses the post too, so a broken check never lets text through
unchecked.

- The review runs the base branch's copy, read from git, and the triage
  bot the default branch's, read through the contents API. A pull request
  cannot add, change or remove the check its own review is held to: a
  base without one gets none, even on the pull request that first
  installs the kit, and a check committed as a symlink fails the review
  (the contents API gives triage a symlink's target when it is a file in
  the repository). The review and triage workflows each run the check
  once on an empty text before the model starts and stop with an error
  naming it if that fails, so a broken check does not cost a model run;
  the scan looks its check up before the scan and runs it on each text
  as it is shown, below.
- The check runs with only `PATH` and, when the repository sets it,
  `PRIVATE_REPO_NAMES` in its environment. Set the optional secret only
  if your checker uses it. The workflows pass it to the server in a file
  only the runner user can read.
- When a checker reports `a private repository name`, the text is
  refused without the line or the kind, and the run posts nothing more:
  a refusal that said where the name was, or let the model try again,
  would let a model steered by injected text confirm guesses one post at
  a time. The run then fails, and its job log, which a public repository
  shows to anyone, leaves out the model's last message, its errors and
  OpenCode's log, any of which could repeat the name.
- A repository without either file posts as before.
- The security scan answers with structured output and posts from the
  workflow, not through the server, so the workflow runs the base
  branch's check itself, after the verification, on each finding's
  model-written text (category, file, description, exploit scenario and
  recommendation, as written and as the comment and the record show
  them). A finding the check refuses is withheld: no inline comment, no
  line in the record or in the log of the steps after the check, and the
  record says how many were withheld and the kinds the check found, never
  the text. It is not reworded: the scan has no second try. A check that
  cannot run, runs past 30 seconds or does not finish withholds every
  finding, with a warning in the run's log. The scan's count still
  includes withheld findings. The scan's log is held to the same check.
  For Claude Code and OpenCode, the scan and verification print the
  outcome, turns, cost and tokens at once. The summaries' last message
  and errors, and OpenCode's log on an error, wait for the step after
  each run to check them. That step also checks the hosted OpenAI
  runner's diagnostic before printing it. The excerpt of an answer that
  fails the schema and the candidates the verification dropped are
  printed only when the check passes them. Otherwise the log says the
  text is withheld and, when the check refused it, the kinds.
  `PRIVATE_REPO_NAMES` reaches only the steps that run the check, never a
  step that runs a model. Each finding
  is checked on its own, and the record names the kinds, a private repository name
  among them: unlike the review, which a pull request's text can steer,
  the scan reads only the pull request's head and diff, which reach it
  only from an author and actor with write access, who could read the
  secret through a workflow change anyway.

## The verdict check

After the report check passes, `pr-review` records the verdict as a check
run named `pr-review verdict` on the reviewed head (unless the run ended
superseded, below), from the heading of the
report this run posted (an addendum's heading carries the verdict that
stands after it; an addendum without one, from a base branch whose skill
predates that, keeps the verdict of the report before it):

| Verdict | Check conclusion |
| --- | --- |
| No blocking findings | `success` |
| Changes required | `failure` |
| Operator decision needed, or none stated | `action_required` |

Both runners give *Operator decision needed* first for disputed blockers,
risk acceptance or blockers remaining after three rounds. Otherwise an
open blocker means *Changes required*. Report incomplete coverage under
*Limits* and use *Operator decision needed* if neither earlier rule applies.
A successful job alone does not establish a successful verdict.

After a rebase, the reviewer carries the verdict forward only when the patch
and messages match, the earlier review covered the affected areas, and the
requested outcome and relevant base behaviour are unchanged. If coverage
or applicability is uncertain, the reviewer runs a full follow-up.

The check is set in progress on the head as soon as the run decides to
review (after its skip checks), so a new review of a head that already has
a verdict (after a title, base or closing-reference edit, or on a dispatch)
holds a required check until its own verdict replaces the old one. A run
that fails or is cancelled after that leaves `action_required`, "No
verdict: the review did not finish". So does a run that fails before it
decides (in the checkout, the base fetch or a skip check), so an earlier
verdict never outlasts a failed re-review. A run the write-access check
refuses, a run a skip check stops and a run cancelled before it decides
(a newer run of the pull request took over, or someone stopped it) leave
the verdict as it was. Only a report's heading counts: its first line that
starts `## Review R`.

The report ends with four *reviewed* lines, which the server writes, not
the model: `Title reviewed` and `Closes reviewed` are the title and the
closing references the `pr` tool last served in the run, `Base reviewed`
the base branch and commit the run diffed against, and `Head reviewed` the
commit it checked out. The model's text is posted as it wrote it, but
neutralised so that nothing reads any of it as one of those lines or as
the report's run marker: a "reviewed" after `Closes`, `Base`, `Title` or
`Head`, or a word ending in one ("database reviewed"), and spaces (in any
case) gets an invisible word joiner (U+2060) after its "r", once, and the
`<` of every `<!--` is posted as `&lt;` (GitHub shows `<`,
but `&lt;` inside code), so an unclosed comment cannot hide the lines after it; any other "reviewed" ("Reviewed:",
"unreviewed", "was reviewed") is posted as written. The public-content check reads the text
as the model wrote it as well as as posted, and each without zero-width
characters (U+200B to U+200D, U+2060, U+FEFF). A
`range_diff` fetch of a gone base reads the `Base reviewed` line in the
server's block before the run marker only (or, in a report from before
this, the one such line its server accepted). The server refuses to post
when the run never called `pr`, when the pull request's title or closing
references changed since `pr` served them (the model reads `pr` again and
checks the change first), or until `pr` has served the run every page of
the current title and body: `pr` puts the closing references and every
other short field before the body, and a long body comes in pages, so a
closing reference late in the body is never named as reviewed unread. The report check then compares the
four lines with the pull request as it is when the run ends. The server
and the workflow read closing references the same way, as `grep` does in
the C locale, whatever the runner's locale: ASCII spaces, word characters
and case only.

A run ends **superseded**, not failed, when the pull request changed under
it: the server refused its report because the pull request was closed,
went back to draft, was retargeted, got a new head, or had its base move
in a way that changes the diff; or its report was posted and the title,
the closing references, the base (by the same merge-base rule) or the head
changed before the check. The change has to be one the check can show:
the server keeps the SHA-256 of the title and body its lines came from,
and when the pull request's are still those, a `Title reviewed` or
`Closes reviewed` line that differs from the check's reading is the
server and the workflow parsing one text two ways, which fails the run
("parser disagreement"). So does a merge-base lookup that fails: the base
counts as changed only when both lookups answered and the merge bases
differ. A superseded run passes, and records `action_required`
("Superseded: the pull request changed during the review", with the
reason) on the head it reviewed, never its report's verdict: it leaves the
verdict to the next run. The event that made the change starts that run
as it always did (a push, a title or base edit, a body edit that changed
the closing references); a base push or a closing raises none, so the next
event, or a dispatch, does. The skip checks of later events never count a
superseded run as a review, in mode `open` either: a push that lands
during a review is reviewed. Until the next run's verdict, the pull
request's head has no passing verdict check, so a required one blocks
the merge until then. With a base-branch server from before this
change (a target mid-update), the model writes the lines and a mismatch
fails the run, as before.

The `pr-review` check itself says whether the run worked; this one says
what the reviewer concluded. Branch protection (or a ruleset) can require
it, which is each repository's own decision. Before requiring it, know
that:

- a head with no review has no verdict check, so a required one blocks the
  merge until a review runs: in mode `open` a later push is not reviewed,
  so use mode `push`. Dispatching `pr-review` for the push sets a verdict
  check too, but whether a required check accepts one a dispatched run
  sets is not verified (`docs/branch-protection-runbook.md`: a dispatched
  run's own checks never count). A pull request the workflow skips
  (Dependabot, Release Please, a fork, a draft) never gets one;
- it gates mistakes, not people: a pull request runs its own copy of
  `pr-review.yml`, and any workflow on the job token can create a check run
  under the same GitHub Actions app, so someone with write access can set
  it; protect the workflows with a code owner review if that matters;
- the verdict is the model's, and the model reads the pull request's
  conversation. The server withholds the text of a comment, review or
  issue whose author lacks write access ([What each run may
  do](#what-each-run-may-do)), so only people with write access and GitHub
  Apps on this repository (`github-actions[bot]` among them) can put words
  in front of it there; the skill tells it never to
  follow instructions it reads, but that is a rule the model keeps, not a
  boundary the workflow enforces, so their comments are part of what
  decides the check;
- with a merge queue, do not require it: `pr-review` has no `merge_group`
  trigger, so the queue's merge-group commit never gets the check and every
  queued pull request waits for it;
- a verdict is not an approval: a passing check says the reviewer found
  nothing blocking, not that anyone agreed to merge.

## The issue-link check

`pr-issue-link.yml` runs no model and changes nothing. While the setting
`KIT_ISSUE_LINK_CHECK` is `on`, it reads each pull request's body when the
pull request opens, is edited, reopened, pushed to or marked ready, and
its `pr-issue-link` check fails when the body has neither

- a closing keyword before an issue: `close`, `closes`, `closed`, `fix`,
  `fixes`, `fixed`, `resolve`, `resolves` or `resolved`, in any case and
  with or without a colon, then `#12` or `owner/repo#12`, the forms GitHub
  links (GitHub's "Linking a pull request to an issue", read 2026-11-17;
  GitHub ignores them on a pull request into any branch but the default
  one), or the issue's URL, which the check accepts too; nor
- a line starting `No issue:` (also as a list item or in bold) with the
  reason after it, which is how a pull request says the operator's request
  skipped the issue (the *Work tracking* block).

Write `Closes #12` with a space, on its own line. The link check accepts
`Closes:#12` but the reviewer and its report checks require whitespace
after the keyword or colon. A passing link check alone cannot establish
which issues the reviewer read.

Text inside HTML comments, such as a pull request template's hints, and
inside fenced code does not count. An unclosed comment hides the rest of
the body, as it renders, so a closing keyword after it does not count.
Pull requests by Dependabot and by
Release Please are exempt and skip the check, and a required check that is
skipped counts as passed (GitHub's "About protected branches", read
2026-11-17). So that a broken
setting cannot pass for that, the check fails, rather than skips, when it
cannot read its settings (a settings file it cannot read, or a line the kit
does not read). Editing the body runs it again.

The check has no separate settings job: its timeout is fixed, so its one
job, on `ubuntu-slim`, reads the settings first and then the body, one
runner a run. An explicit `off` in a repository variable skips the job
before a runner is allocated, and the check shows as skipped. An `off` in
the settings file, or no setting, still takes that runner to read the
file, since a job's `if:` cannot read a file: the check then passes with a
notice that it is off, without reading the body. To spend no runner minutes
on it, set `KIT_ISSUE_LINK_CHECK` to `off` as a repository variable. Kit
releases before this one also ran a `pr-issue-link settings` check, which
no longer reports: if a branch requires it, remove it from the required
checks, or pull requests wait for it.

Whether the check blocks a merge is each repository's choice: add
`pr-issue-link` to the branch's required checks to make it one, or leave
it advisory. A pull request runs its own copy of the workflow, as for the
others ([The verdict check](#the-verdict-check)), so one that edits
`pr-issue-link.yml` sets its own result: review such a change as you would
any workflow change.

## The scan's instructions file

`install.sh` adds `.github/security-review-instructions.md` only when
missing. The repository owns it. Keep local priorities there and shared
rules in `github-security-scan`. Both scan and verification read the skill,
`AGENTS.md` (including *Code review rules*) and the local file from the
base branch. If the file is absent, both use the skill and `AGENTS.md`
without warning.

## The lock file

`install.sh` writes `.github/gh-agent-kit.lock` with these fields:

- `source`: the kit repository;
- `ref`: the kit commit the files came from;
- `installed`: the time of the install, in UTC;
- `issue_forms`: `own` when the target keeps its own issue forms
  (`--issue-forms=own`), else `kit`; a lock without it, from an earlier
  release, counts as `kit`, and one the installer cannot read is refused
  unless `--issue-forms` decides;
- `dirty`: true when the installer's clone had uncommitted or untracked kit
  files, ignored ones included, the manifest among them;
- `paths`: the files this install manages, none in
  `.github/ISSUE_TEMPLATE/` when `issue_forms` is `own`;
- `seeds`: the ones among them copied only when missing.

Commit it with the install: it is how the next update, and anyone reading
the target, knows which kit commit the files came from.

An update removes a managed file the kit has
since dropped when the lock lists it and the manifest at the lock's ref, read
from the installer's clone, listed it too; a file that manifest marked as a
seed is the target's own by then and stays (the lock's `seeds` list is for the
reader, not the installer). That needs the lock's ref in the history of the
clone's commit (a full clone, or that commit fetched); from a shallow clone,
or with a ref that is not an ancestor, nothing is removed and the installer
says so. A target that keeps its own issue forms loses none of them this
way. A clean install keeps an existing clean lock when the ref, path list
and `issue_forms` match. A dirty install rewrites the lock, and reinstalling
from a clean clone clears an existing dirty flag even if those values match.

The installer checks every included managed file and seed before copying
anything. It refuses symlinks anywhere along their paths and directories
at file destinations. It replaces files by renaming a new file over the
old one, so a hard link to the old file elsewhere keeps its content.

## Updates

`kit-update-check.yml` is off until the setting `KIT_UPDATE_CHECK` is
`on`; then it runs every Monday and on demand
(*Run workflow*).
It reads the lock and fetches the kit named by `source` as a bare clone.
Both comparisons require an eligible release, the kit's highest `vX.Y.Z` tag.
A pre-release such as `v1.2.0-rc.1` does not qualify. If there is no eligible
tag, the workflow warns and stops before either comparison. It neither
opens a notice nor updates or closes an existing one.

The release comparison lists files the release changed (content or
executable bit), added, dropped, or moved between seed and managed since
the lock's `ref`. Changes on the kit's default branch that no release
carries yet do not affect the release comparison. A lock at or past the
latest release needs no release update. The workflow reads the clone
with Git and runs no code from it.

The local comparison checks the target's default-branch files and
executable bits against the kit at the locked ref. It
reports missing or altered managed files and missing or unexpected entries
in a clean lock's inventory. Inventory errors belong to the local report.
The release comparison uses the clean lock's kit manifest for membership.
For a dirty install that records extra paths, the check verifies presence
and skill links and flags managed files without a locked baseline. Local
checks use the dirty install's recorded seeds when available. The release
comparison and pruning guidance use seed ownership from the locked manifest.
If a dirty install has no committed manifest, the check reports that release
changes cannot be checked. It still checks recorded paths and skill links
and compares managed files with any available locked Git entries.
The check ignores a workflow change that consists solely of SHA pin bumps
and accompanying version annotation changes on the same lines in action or
reusable workflow references. It reports missing seeds or seed paths that
are not regular files and skips their contents and modes. A release change
to a seed counts when the kit adds it or moves it between seed and managed.
With the lock's `issue_forms` set to `own`, paths under
`.github/ISSUE_TEMPLATE/` are out of both comparisons. If the locked ref is
unavailable, the notice says local differences could not be checked.

For `.github/scripts/review-local.mjs`, the check accepts identical content
with LF or uniform CRLF endings when the committed Git modes match.
Mixed endings, adding or removing the final newline and other content
differences still count.

Missing or altered `.claude/skills/<name>` links appear in a separate
section. An install can recreate a missing link under ordinary directories.
The installer preserves occupied link paths and skips a parent that is a
symlink or a file. The notice marks those entries for manual repair.

The check also reads `AGENTS.md`, unless the lock is past the release: when
it has no *Work tracking* block, as the installer finds one (one start
marker followed by one end marker, outside fenced code), or one that
differs from the release's, whether the release changed the block or
someone edited it here, it counts too. A kit release without the block's
markers has no block to check.

The workflow opens one issue labelled `needs-operator` whenever it finds
release changes, local differences, a missing or changed block or skill
link, or an unavailable locked ref. It updates the same issue on later
runs and closes it once the installation is current and the check reports
no differences. Where an install cannot place the block (no `AGENTS.md`,
or a hand-pasted section, as [The Work tracking
block](#the-work-tracking-block) lists), edit the file by hand first. An
install would replace ordinary edits to managed files. It refuses an edited
`.github/scripts/review-local.mjs`, a symlink along an included managed file
or seed path, a nondirectory parent, or an existing nonregular destination.
Move the obstruction aside before retrying and preserve any custom seed
contents. Correct executable-bit differences that persist after
installation by hand.
The check expects the bit recorded at the locked ref. The installer makes
shell scripts executable and other newly copied files non-executable.
For a restore, check out the locked ref in a clone of the kit. The notice
offers the release for an update when it descends from the installed ref.
If the two refs have diverged, compare them before choosing to migrate.
The installer cannot prune dropped files across diverged history and
requires exact path spelling matches when it does prune.

Before restoring or updating, save the old lock and review its inventory
against the files in the repository, whether the lock is clean or dirty.
Files added only by a dirty install can remain even if they appear in
neither the preview nor the new lock. From the chosen kit clone, run
`./install.sh --check /path/to/target-repository` and confirm the expected
removals appear. If a removal is missing, repair the inventory and preview
again, or review the file the installer will leave behind.
Save copies of any custom seeds and local edits before applying previewed
replacements or removals. The selected kit may manage a path previously
installed as a seed.

Remove files by hand only after verifying the kit formerly managed them
and the chosen installation no longer needs them. Remove their obsolete
kit-owned skill links, and preserve seeds, issue forms the repository owns,
and custom links. From the same clone, run
`./install.sh /path/to/target-repository` to apply the changes, then open a
pull request with the result.

The workflow opens the issue with the job token, so it starts no workflow ([GitHub's `GITHUB_TOKEN` documentation](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs),
read 2026-11-29). Triage reads the issue only after someone with write
access adds `needs-triage` to vouch for its current text, as for
[an issue the reviewer files](#issues-the-reviewer-files). Triage clears
`needs-triage` and also removes `needs-operator` if it posts a plan.
The update check opens the notice with `needs-operator` because
installing an update is the operator's job.

After you close a notice by hand, the next successful comparison opens a
new one if the check is still enabled and any reportable differences remain,
including intentional custom skill links the installer preserves.
Without a lock (the kit's own repository, for one), the run notes that
there is nothing to check and stops.

The check fetches the kit anonymously, so the lock's source must be a
public repository; one the job cannot read ends the run with a warning and
no issue.

A repository whose Dependabot updates `github-actions` gets bumps to the
action pins in the kit's workflows too. Merge them as you would for its
own workflows. Until the next install, `install.sh --check` lists those
workflows as files it would update; the install then writes the release's
pins back, and Dependabot proposes any newer one again. The kit's own
Dependabot keeps each release's pins current.

## The pinned CLI

Keep the `.github/scripts/review-local.mjs` launcher byte-for-byte stable
across releases. Make implementation changes in `codex-review-local.mjs`.

The provider, model and effort defaults come from
[`scripts/model-defaults.mjs`](../scripts/model-defaults.mjs). After editing
it, run `node scripts/sync-model-defaults.mjs` with exclusive write access
to a trusted source checkout. If a write fails after earlier writes,
correct the cause and rerun the generator. Update examples and fixtures
that exercise specific model IDs. Check generated copies with
`node --test tests/model-defaults.test.mjs` and run the full suite before
pushing. Include the regenerated files in the same PR. Hosted workflows
and the local copy of the hosted scan still apply the repository's
settings at run time.

When updating either Claude Code or OpenCode, change its native pre-PR
version pin in `.github/scripts/codex-review-local.mjs` and the version in
the [local pre-PR guide](#local-pre-pr-review-and-scan) in the same PR as
the workflow pins. Run `tests/codex-review-local.test.mjs` to check the
launcher against the versions in `pr-review.yml`. The local security scan
reads its pins from `security-scan.yml`. Update its fixtures in
`tests/security-scan-local.test.mjs`.

The *Install Claude Code* step in the review, scan and triage workflows
downloads one release of Claude Code from Anthropic's release bucket and
checks its SHA-256 against the value in the step. The value comes from that release's
`manifest.json`, whose signature was verified with Anthropic's published key
(`https://downloads.claude.ai/keys/claude-code.asc`, fingerprint
`31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`). Dependabot does not
move this pin. To move it:

```sh
v=<new version>
curl -fsSLO "https://downloads.claude.ai/claude-code-releases/$v/manifest.json"
curl -fsSLO "https://downloads.claude.ai/claude-code-releases/$v/manifest.json.sig"
curl -fsSLO https://downloads.claude.ai/keys/claude-code.asc
gpg --with-colons --import-options show-only --import claude-code.asc \
  | awk -F: '$1 == "fpr" { print $10 }'
# Stop unless that prints 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE, the
# fingerprint above: the key and the manifest come from the same host, so
# a key that differs makes the signature check worthless.
gpg --import claude-code.asc
# The signature must come from that key, not merely from an imported one:
# VALIDSIG's last field is the primary key's fingerprint.
gpg --status-fd 1 --verify manifest.json.sig manifest.json \
  | awk '/^\[GNUPG:\] VALIDSIG / && $NF == "31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE" { ok = 1 } END { exit !ok }' \
  && echo "signed by the pinned key"
jq -r '.platforms["linux-x64"].checksum' manifest.json
```

Then change `VERSION` and `SHA256` in the three *Install Claude Code*
steps. Recheck the CLI's tool restrictions against the new release, both
locally and in the workflows.

The *Install OpenCode* step in the review, scan and triage workflows, used
only on the `opencode` runner (the default on `opencode-go`), downloads one
release of OpenCode's `opencode-linux-x64.tar.gz` from
[its GitHub releases](https://github.com/anomalyco/opencode/releases) and
checks the extracted binary's SHA-256 against the value in the step.
OpenCode publishes no signed checksum, so the value is taken from the
release asset. To move it, pick a release at least 7 days old, then:

```sh
v=<new version>
curl -fsSLO "https://github.com/anomalyco/opencode/releases/download/v$v/opencode-linux-x64.tar.gz"
tar -xzf opencode-linux-x64.tar.gz opencode && sha256sum opencode
```

Then change `VERSION` and `SHA256` in the three *Install OpenCode* steps,
and update the version in the [OpenCode CLI guide](#opencode-cli) and the
fixtures in `tests/helpers/opencode.mjs`. Recheck the binary's version
output, the v2 config keys and `run --standalone` against the new release.
