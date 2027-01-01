# Current work

Dated status for whoever picks this repository up next: work in progress,
decisions and when they were made, and anything deliberately not set up yet.
`AGENTS.md` holds the durable rules; status that can go stale belongs here.

Date each entry, and delete it once it no longer applies.

## Maintainer instructions (2026-12-12)

This repository adopted [gh-repo-bootstrapper v0.29.2](https://github.com/bydradev/gh-repo-bootstrapper/releases/tag/v0.29.2).
The updated review rules, skills and runbook apply to work on the kit
itself. The files the kit installs in other repositories are unchanged.

## In progress

### Publication rules transition (2027-01-02)

Keep the publication rules in `AGENTS.md` and `public-content-check` in sync.
Check the review workflow’s skill selection against the merged base before
shortening `AGENTS.md`. Confirm restoration in the follow-up PR’s log and
remove this entry in that PR. (Preparation PR [#259](https://github.com/bydradev/gh-agent-kit/pull/259).)

### Supporting excerpts for local review and scan (2026-12-30)

The [local pre-PR commands](setup.md#local-pre-pr-review-and-scan) add
`--context-lines` for supporting evidence that would exceed the prompt
budget as a whole file. This supports
[issue #256](https://github.com/bydradev/gh-agent-kit/issues/256). Reports record
the supplied ranges and flag missing changed evidence for supplemental review.

### Installed kit differences in weekly notices (2026-12-30)

[Issue #232](https://github.com/bydradev/gh-agent-kit/issues/232) adds a
comparison of the target's committed kit files and Claude Code skill links
with the locked kit ref. The existing notice separates those differences
from release changes and marks links that need manual repair.

### Hosted review and triage reliability (2026-12-28)

[#248](https://github.com/bydradev/gh-agent-kit/issues/248) makes hosted
local scans interruptible during GitHub and Git requests and makes weekly
and manual triage sweeps queue issues without a model. Individual triage
still uses its selected provider. Hosted OpenAI settings require at least
17 turns for review, four for scan and verification, and ten for
triage. Default budgets and other providers' ranges carry forward.

### Model defaults and hosted scan launcher (2026-12-28)

[#247](https://github.com/bydradev/gh-agent-kit/issues/247) updates the
[model and effort defaults](../README.md#how-it-runs) and adds
`review-local.mjs scan --hosted` to run the default branch's scanner
locally with GitHub settings. The [setup guide](setup.md#upgrading-model-defaults)
lists overrides for keeping the previous defaults. Use the
[installed procedure](../.github/gh-agent-kit/scan-stand-in.md) for
stand-in launch and posting.

Verified the selected efforts with a local Claude Code request capture,
OpenCode's model list and the OpenAI catalog. See the [setup guide](setup.md)
for dated sources and the Claude Code compatibility note.

### Local pre-PR review and scan with three runners (2026-12-28)

[#245](https://github.com/bydradev/gh-agent-kit/issues/245) adds
[`review-local.mjs`](setup.md#local-pre-pr-review-and-scan) for review and
scan with Claude Code, OpenCode Go or Codex. It defaults to Claude Code.
The standalone `codex-review-local.mjs` still defaults to Codex.
Both support private repeat rounds with committed evidence.

The kit generates its local and hosted provider defaults from
[`scripts/model-defaults.mjs`](../scripts/model-defaults.mjs). The
[local copy of the hosted scan](setup.md#the-local-security-scan) keeps
its prepared checkout, GitHub settings and trust checks. Publishing a
stand-in requires a PR and the procedure's manual checks.

### Local review and hosted scan stand-ins across providers (2026-12-27)

[#243](https://github.com/bydradev/gh-agent-kit/issues/243) adds Claude
Code and OpenCode to [local pre-PR review](setup.md#local-pre-pr-review-and-scan)
and adds the OpenAI Responses API to the
[installed scan stand-in procedure](../.github/gh-agent-kit/scan-stand-in.md).
Targets gain these paths when the updated installed files reach their
default branch. Existing provider settings and secrets carry forward.

### Hosted OpenAI and local model settings (2026-12-27)

[#240](https://github.com/bydradev/gh-agent-kit/issues/240) adds opt-in
[OpenAI Responses API runs](setup.md#hosted-openai) for review, scan and
triage. Local Codex review and scan also accept model and effort flags.
Existing installations keep their provider settings.

### Local Codex review and scan (2026-12-27)

[#237](https://github.com/bydradev/gh-agent-kit/issues/237) adds an
installed local command for reviewing and scanning committed changes with
GPT-6.2 Sol at xhigh effort, including repeat rounds before opening a PR.
See [local pre-PR review and scan](setup.md#local-pre-pr-review-and-scan).

### OpenCode v2 upgrade (2026-12-24)

[#197](https://github.com/bydradev/gh-agent-kit/issues/197):
`pr-review`, `security-scan`, `issue-triage` and the local scan now pin
OpenCode 2.5.1 and use v2's native configuration (`permissions` rules
array, `mcp.servers`, `providers.<id>.settings`, `update`, `agents`),
`GET /api/model` for the model and variant checks, `--standalone` for
runs, and `run --format json` events for the scan and its verification.
The scan no longer uses the v1 server flow or session export, and the v1
plugin-install seed is gone. Verified on 2026-12-24 with the v2.5.1
darwin-arm64 binary (the workflows pin linux-x64) and a live OpenCode Go
key: a normal Go run answered `OK`; a checkout
read worked while `.git/HEAD` and an outside file were refused (`Permission
denied: read` and `external_directory`); the scan-input directory allowance
worked; the agent-kit MCP server connected and `agent-kit_log` returned the
git log; a real unavailable-model v2 error event classified as `other`; and
a v2 capacity-refusal error event from a local endpoint classified as
`capacity refusal` with a 1 s pause.

### Reading a stalled scan's progress lines (2026-12-27)

[#135](https://github.com/bydradev/gh-agent-kit/issues/135) (stop a stalled
scan pass and start it once more) is still open: its stall limit needs
progress lines from scans that reached their time limit. For each, read the
last `progress:` line in the cancelled step's log (`docs/setup.md`, *The
security scan*) and count the runs of each kind, with their `total`, before
choosing a limit. With OpenCode v2 the lines come from the run's event file,
`opencode-attempt.jsonl` in the runner's temp directory, not from a server:

- `model_progress=no` with a `since_event` of many minutes and a steady
  `turns` is a run that stopped writing events; `model_progress=yes` with
  rising `turns` is a slow run. `since_event` moves only when OpenCode
  writes an event, so a gap shorter than one model step is not a stall.
- `cli_state=retry` is OpenCode's own retry of a model request. 2.5.1
  retries a request up to 10 times and numbers them from 2, so
  `cli_attempt` reaches 11, not 1.19.3's 5; retries while the machine has
  no network path to the provider are not held to that count, for up to an
  hour ([source](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/model-retry.ts),
  and a run against a local endpoint that always answered 503, on
  2026-12-27). The count starts again with each model step.
  `cli_attempt_max=0` does not rule out a retry between two lines.
- v1's "server did not answer" case is gone. When `turns` and `since_event`
  turn `unknown` after earlier lines had values, `cli_state=idle` means a
  new attempt has written no event yet (many such lines are a stall too),
  and `cli_state=unknown` that the event file could not be read.
- `retries` and `retry_wait` are the workflow's own retries.

### Hosted scan timeouts (2026-12-12)

The [stand-in procedure](../.github/gh-agent-kit/scan-stand-in.md) now
distinguishes a confirmed job timeout from a generic stop signal. Targets
pick up the rule when the kit update reaches their default branch.

### Where the local scan's command comes from (2026-12-12)

[#201](https://github.com/bydradev/gh-agent-kit/issues/201): the operator
chose (2026-12-12) to trust the default branch as it stands, without
requiring branch protection, for the local scan's command and the
public-content check its `post` step runs, and to give a pull request
whose base is another branch no stand-in. The kit's lock commit was the
alternative: it would still be read from the same default branch, and the
contents API also serves commits that exist only in forks. Targets pick
this up with their next kit update; a result written before it lacks
`default_branch`, so `post` asks for a new scan.

### Re-running a run whose runner shut down (2026-12-11)

[#184](https://github.com/bydradev/gh-agent-kit/issues/184):
`rerun-on-runner-shutdown.yml` re-runs once the failed jobs of a model
workflow's run whose runner shut down. `workflow_run` starts only from the
default branch, so it first runs once merged; GitHub's documentation does
not say whether the job token may call the re-run endpoint, so check the
first real shutdown's listener run (a notice, then a second attempt of the
failed run).

### The issue-link check's runner (2026-12-11)

[#194](https://github.com/bydradev/gh-agent-kit/issues/194): the
issue-link check now reads its settings in its one job, and an explicit
`off` repository variable skips it before a runner is allocated. Over
2026-11-10 to 2026-12-09 this repository had 151 issue-link runs that took
a runner, each a settings job alone (151 rounded minutes), since the check
is unset here; 11 more settings jobs were cancelled while queued. That
cost stays until `KIT_ISSUE_LINK_CHECK` is set to `off` as a repository
variable; where the check is on, each run saves one job. Re-measure with
`scripts/outcomes.mjs`, which now reports the check's jobs a run.

### A model step the runner stops (2026-12-09)

[#146](https://github.com/bydradev/gh-agent-kit/issues/146): the two
exit-143 failures of 2026-12-06 were the GitHub-hosted runner shutting
down, not the model's CLI. The runner logged `The runner has received a
shutdown signal` just before the exit code, a line the check-run
annotations leave out. Each model step now stops its CLI when the runner
signals it, and annotates `cause: runner shutdown or cancel`
(`docs/setup.md`, *When a model run fails*). That annotation has not yet
been seen on a real shutdown, so check the next one's log. An automatic
re-run is [#184](https://github.com/bydradev/gh-agent-kit/issues/184).

### Asking the reviewer again for its report (2026-12-07)

[#134](https://github.com/bydradev/gh-agent-kit/issues/134): on the
OpenCode runner, a review run that ends cleanly without posting its report
is asked for it once more in the same session (`docs/setup.md`, *OpenCode
CLI*). The issue records 10 review runs that failed with "the reviewer
posted no report" in the installed repositories over the 30 days to
2026-12-04; compare that count over the 30 days after this change is
installed in them. A run that is asked again and then fails in its run
step (an error, the time budget or the turn limit) no longer ends with
that message, so that count alone overstates the effect: also count the
review runs whose log has the "asked once more" warning, by how they
ended (a report posted, a run-step failure by its class, or "the reviewer
posted no report"). The Claude Code runner keeps no session and is not
covered.

### Outcome baseline, 2026-10-21 to 2026-12-04 (2026-12-07)

[#130](https://github.com/bydradev/gh-agent-kit/issues/130): the figures
every later change to the review, the scan or triage is measured against.
`scripts/outcomes.mjs` gave them on 2026-12-07 for the 12 repositories
that had the kit installed, over pull requests, issues and Actions runs
created from 2026-10-21 to 2026-12-04 (whole UTC days); no repository was
unreadable, and nothing was read in part. The script makes GET requests
only. To rerun it, keep the list of repositories in a file outside this
repository and run

```sh
node scripts/outcomes.mjs --repos-file=<list> --since=2026-10-21 --until=2026-12-04 \
  --cache=<scratch directory outside this repository>
```

The run took about 5,400 requests. Add `--per-repo` for a row per
repository; that output names private repositories, so it stays local and
is never committed. Delete the cache when done: it holds the
repositories' text. `docs/reports/README.md`, *Measuring outcomes*, says
more.

Checked against the assessment of 2026-12-04 to 2026-12-06, the figures
agree to within a few per cent, and differ where the two counted
differently:

- Pull requests 1,237 against 1,231, issues 533 against 529 (489 triaged
  against 485) and scanned pull requests 776 against 769 (758 against
  751 with no findings): the script counts what was created in whole UTC
  days of the window, and the assessment's exact cut-off is not recorded.
- Reports 1,393 against 1,384: the script takes a report's heading from
  its first line that starts `## Review R`, as the review workflow does,
  so it also counts reports with a line above the heading and bare
  addenda, and only reports dated up to the window's end.
- Findings 677 against about 670, and 50 P1 against 49: the script counts
  a finding once per pull request and ID across the list, table and
  heading forms (two on one line, a severity in a later cell or in
  parentheses), and leaves out anything under *Earlier findings* or
  attributed to another reviewer, a finding restated from an earlier
  round, a nested list item, and anything in a code block. No finding ID
  stood where an entry starts in a form it does not read (another
  reviewer's IDs and mentions after an entry are not counted as such), and
  no entry sat under a title it does not read as a findings title. No P0
  in either.
- Issues closed by a merged pull request, 399: a closing keyword counts
  only outside HTML comments and fenced code, as GitHub links it, and pull
  requests created before the window but merged in it are read too; on
  this window neither changed the figure.
- Failed or timed-out model runs: the assessment had 99 of about 2,940 in
  the 30 days before it; the script gives 196 of 3,022 over the 45-day
  window, and 103 of 2,419 for 2026-11-05 to 2026-12-04. Its denominator
  is model jobs whose model step started, less those superseded by a
  newer run (205 reviews, 38 scans and 10 triage runs in the window), so
  it is smaller than a count of runs; the assessment's 30 days also ended
  later. The wider rate adds the 21 main jobs that failed before their
  model step, 11 of them before any step ran, to both parts, and leaves
  out, as the model-job rate does, those that skipped their model step by
  design, were superseded or were cancelled while queued: 217 of 3,043.
  The output lists them by workflow and step.
- Two scan records from 2026-10-22, written by a release before the
  record carried an outcome line, are counted as unrecognised.
- The time limit is told from a superseded cancel by the job's
  annotations: both have the conclusion `cancelled` in the API (the
  script's header cites the documentation and the runs it was checked
  on).

The script's aggregated output:

```text
Repositories: 12; unreadable with this token: 0.
Partial reads: 0 runs whose jobs could not be read (their jobs are missing from every figure below), 0 cancelled jobs whose annotations could not be read.

## Review
Pull requests created in the window: 1,237; with at least one review report: 759.
Review rounds per reviewed pull request: mean 1.76, median 1, p90 3, max 11; 1 round 421, 2 rounds 198, 3 rounds 80, 4 or more 60.
Reports: 1,393 (1,317 full reports, 76 addenda).
Bot comments containing "## Review R" that did not parse as a report: 0.
Share of reports with no new finding (a finding is new the first time its ID appears under *Findings* on that pull request):
- R1: 395 of 755 (52%)
- R2: 265 of 327 (81%)
- R3: 109 of 138 (79%)
- R4+: 76 of 97 (78%)
- R2 and later: 450 of 562 (80%)
- all full reports: 845 of 1,317 (64%)
- all reports, addenda included: 914 of 1,393 (66%)
Reports by runner (from the *Reviewer* line): Claude Code 303, OpenCode 1,090.
Findings (unique by pull request and ID): 677; P0 0, P1 50, P2 391, P3 236.
Finding IDs in a findings section not read as an entry: 0.
Entries under a title read neither as findings nor as earlier findings, and not read elsewhere in their report (not counted above): 0.
Final status (the latest status a later report of the same reviewer gave under *Earlier findings*; "no later status" when no later report restated it):
| Severity | Open | Partly fixed | Fixed | Withdrawn | Superseded | Declined | Accepted | no later status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 39 | 6 | 1 | 0 | 2 | 2 |
| P2 | 1 | 8 | 317 | 6 | 0 | 4 | 3 | 52 |
| P3 | 10 | 3 | 158 | 2 | 0 | 8 | 0 | 55 |

## Security scan
Pull requests with a scan record: 776. Latest scan: completed with no findings 758, completed with findings 4 (4 findings), did not complete 12, unrecognised 2.
Candidates: 6 latest scans had candidate findings, 8 candidates in all, of which the verification kept 4.
The record is one comment the workflow edits after each scan, so these are each pull request's latest scan, not every scan.

## Triage
Issues created in the window: 533; triaged (at least one triage comment): 489 (92%).
Triage comments: 409 plans, 92 revised plans, 83 questions. Issues with a plan: 456; whose latest triage comment asks questions: 33; triaged more than once: 77.
Issues closed by a merged pull request (a closing keyword in the body of a pull request merged in the window, outside HTML comments and fenced code): 399.

## Final-head coverage
Pull requests created and merged in the window: 1,173. Merged head had a completed review: 747 (64%); a completed scan: 432 (37%); both: 428 (36%).
A completed review is a report whose *Head reviewed* line names the merged head; a completed scan is a record whose last completed scan names it.

## Model jobs
A model job is a job of pr-review, security-scan or issue-triage in which a model step started (Run the review, Run the scan, Verify the candidate findings, Run the triage, or its OpenCode form, and the security-review action the scan ran before 2026-10-23); one per run attempt. The runner is read from the step that ran. "Not started" counts main jobs that ended before their model step: skipped by design, or failed, timed out or cancelled first; "unrecognised" counts main jobs with none of those steps.
Failure rate of model jobs: 196 of 3,022 (6%). Numerator: model jobs that failed or reached their time limit. Denominator: model jobs whose model step started, less those superseded by a newer run; jobs cancelled by hand stay in the denominator; skipped jobs and jobs that ended before their model step are in neither.
Wider failure rate: 217 of 3,043 (7%). Numerator: main jobs that failed or reached their time limit, in their model step, before it, or before any step ran. Denominator: main jobs, less those skipped by design, superseded or cancelled while queued.
Time limit and superseded are told apart by the job's annotations (the API gives both the conclusion "cancelled"); a cancelled job with neither annotation is "cancelled (by hand or other)".

| Workflow | Runs listed (not skipped) | Model jobs | Success | Failure | Timed out | Superseded | Cancelled, other | Failure rate | Model-job minutes | Unrecognised jobs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pr-review | 2,064 | 1,672 | 1,353 | 94 | 19 | 205 | 1 | 8% | 9,534 | 1 |
| security-scan | 2,059 | 934 | 841 | 41 | 12 | 38 | 2 | 6% | 2,606 | 0 |
| issue-triage | 713 | 669 | 629 | 20 | 10 | 10 | 0 | 5% | 2,005 | 0 |

Main jobs that ended before their model step, by how they ended:
| Workflow | skipped by design | failure | timed out | superseded | cancelled (by hand or other) | cancelled (unclassified) | cancelled while queued |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pr-review | 353 | 10 | 0 | 9 | 0 | 0 | 55 |
| security-scan | 1,132 | 8 | 0 | 3 | 0 | 0 | 8 |
| issue-triage | 12 | 3 | 0 | 1 | 0 | 0 | 0 |

Failures and time limits before the model step, by the step they stopped at (outside the model-job failure rate, inside the wider one):
| Workflow | Outcome | Step | Jobs |
| --- | --- | --- | --- |
| pr-review | failure | (no step ran) | 6 |
| pr-review | failure | Refuse pull requests beyond GitHub's diff limits | 2 |
| pr-review | failure | Install OpenCode | 1 |
| pr-review | failure | Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 | 1 |
| security-scan | failure | (no step ran) | 5 |
| security-scan | failure | Install OpenCode | 1 |
| security-scan | failure | Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 | 1 |
| security-scan | failure | Refuse pull requests beyond the scan's limits | 1 |
| issue-triage | failure | Refuse an issue whose author, or an issue event whose actor, lacks write access | 2 |
| issue-triage | failure | Install OpenCode | 1 |

Failed, timed-out and superseded model jobs by runner:
| Workflow | Runner | Failure | Timed out | Superseded | Cancelled, other |
| --- | --- | --- | --- | --- | --- |
| pr-review | Claude Code | 34 | 9 | 16 | 0 |
| pr-review | OpenCode | 60 | 10 | 189 | 1 |
| security-scan | Claude Code | 22 | 0 | 8 | 0 |
| security-scan | OpenCode | 19 | 12 | 30 | 2 |
| issue-triage | Claude Code | 4 | 4 | 1 | 0 |
| issue-triage | OpenCode | 16 | 6 | 9 | 0 |

Model jobs by the step that failed (or, for a cancelled job, the step that was running; else the last step that started):
| Workflow | Outcome | Step | Jobs |
| --- | --- | --- | --- |
| pr-review | superseded | Run the review on OpenCode | 183 |
| pr-review | failure | Fail when no review report was posted | 36 |
| pr-review | failure | Run the review | 31 |
| pr-review | failure | Run the review on OpenCode | 27 |
| pr-review | superseded | Run the review | 14 |
| pr-review | timed out | Run the review on OpenCode | 10 |
| pr-review | timed out | Run the review | 9 |
| pr-review | superseded | Fail when no review report was posted | 8 |
| pr-review | cancelled (by hand or other) | Run the review on OpenCode | 1 |
| security-scan | superseded | Run the scan on OpenCode | 30 |
| security-scan | failure | Run the scan | 22 |
| security-scan | failure | Run the scan on OpenCode | 19 |
| security-scan | timed out | Run the scan on OpenCode | 12 |
| security-scan | superseded | Run the scan | 7 |
| security-scan | cancelled (by hand or other) | Run the scan on OpenCode | 2 |
| security-scan | superseded | Run anthropics/claude-code-security-review@0c6a49f1fa56a1d472575da86a94dbc1edb78eda | 1 |
| issue-triage | failure | Run the triage on OpenCode | 16 |
| issue-triage | superseded | Run the triage on OpenCode | 9 |
| issue-triage | timed out | Run the triage on OpenCode | 6 |
| issue-triage | timed out | Run the triage | 4 |
| issue-triage | failure | Run the triage | 4 |
| issue-triage | superseded | Run the triage | 1 |

Duration of each model step (minutes:seconds; median and p90 are nearest-rank), by how its job ended:
| Workflow | Step | Job | Steps | Median | p90 | Max |
| --- | --- | --- | --- | --- | --- | --- |
| pr-review | Run the review on OpenCode | failed or timed out | 70 | 5:38 | 21:50 | 30:01 |
| pr-review | Run the review on OpenCode | succeeded | 1,064 | 4:35 | 12:36 | 28:39 |
| pr-review | Run the review on OpenCode | superseded or cancelled | 190 | 3:34 | 11:13 | 27:51 |
| pr-review | Run the review | failed or timed out | 43 | 0:02 | 29:58 | 30:04 |
| pr-review | Run the review | succeeded | 289 | 1:10 | 2:29 | 28:57 |
| pr-review | Run the review | superseded or cancelled | 16 | 2:28 | 21:45 | 25:00 |
| security-scan | Run anthropics/claude-code-security-review@0c6a49f1fa56a1d472575da86a94dbc1edb78eda | succeeded | 5 | 3:02 | 5:17 | 5:17 |
| security-scan | Run anthropics/claude-code-security-review@0c6a49f1fa56a1d472575da86a94dbc1edb78eda | superseded or cancelled | 1 | 4:16 | 4:16 | 4:16 |
| security-scan | Run the scan on OpenCode | failed or timed out | 30 | 5:30 | 29:53 | 59:45 |
| security-scan | Run the scan on OpenCode | succeeded | 643 | 0:47 | 6:40 | 19:15 |
| security-scan | Run the scan on OpenCode | superseded or cancelled | 32 | 3:57 | 11:04 | 46:24 |
| security-scan | Run the scan | failed or timed out | 22 | 0:01 | 0:03 | 0:03 |
| security-scan | Run the scan | succeeded | 193 | 0:18 | 1:57 | 10:02 |
| security-scan | Run the scan | superseded or cancelled | 7 | 4:57 | 9:59 | 9:59 |
| security-scan | Verify the candidate findings on OpenCode | succeeded | 7 | 3:11 | 5:56 | 5:56 |
| issue-triage | Run the triage on OpenCode | failed or timed out | 22 | 3:44 | 15:00 | 15:01 |
| issue-triage | Run the triage on OpenCode | succeeded | 464 | 2:57 | 5:34 | 14:57 |
| issue-triage | Run the triage on OpenCode | superseded or cancelled | 9 | 1:14 | 2:50 | 2:50 |
| issue-triage | Run the triage | failed or timed out | 8 | 0:02 | 15:00 | 15:00 |
| issue-triage | Run the triage | succeeded | 165 | 0:37 | 0:46 | 3:59 |
| issue-triage | Run the triage | superseded or cancelled | 1 | 0:46 | 0:46 | 0:46 |
```

### Triage for issues the reviewer files (2026-11-25)

[#80](https://github.com/bydradev/gh-agent-kit/issues/80): an issue
`github-actions[bot]` opened (the reviewer's `file_issue`) is triaged once
the operator adds `needs-triage`, which vouches for its text. Until a
release with it reaches a target, agent work on such an issue there
still needs a waiver or a re-file under the operator's account
(bydradev/gh-repo-bootstrapper#288 met this). The five hardening branches of
2026-10-29 to 2026-11-02 all landed by 2026-11-25 (#87, #88, #89, #91,
#95) and are deleted.

### Target round for v0.5.x (2026-11-17)

[#48](https://github.com/bydradev/gh-agent-kit/issues/48) shipped in v0.5.0:
`install.sh` writes and checks the *Work tracking* block, the
`github-issue-file` skill and the flow for work the operator asks for
directly, the 13 labels and the issue-link check. This repository ran
`sync-labels.sh --migrate`. In the target round, v0.5.0's
`mcp-server.mjs` failed the Prettier check targets run
([#52](https://github.com/bydradev/gh-agent-kit/issues/52)); the targets
that run Prettier take the v0.5.1 patch instead, and each target runs
`sync-labels.sh --migrate` once its update merges.

### Public release (2026-10-26, public since 2026-10-27)

The operator chose to publish the kit as a new public repository named
`gh-agent-kit`, made from one squashed commit of the original repository's
tree after its last release, with the original renamed and kept private.
The pull request, issue and version numbers these docs cited were the
original repository's, so they were reworded before the squash. This
repository went public on 2026-10-27.

It numbers its releases afresh from 0.1.0 (the operator's choice,
2026-10-27). The root commit set Release Please's `initial-version` to
`0.1.0` and left `.release-please-manifest.json` empty, so with no earlier
release to bump from Release Please proposed 0.1.0 as the first release
(release-please v17.6.0, the version release-please-action v5.0.0 depends
on, `src/strategies/base.ts`, read 2026-10-27). v0.1.0 was released on
2026-10-27. Release Please ignores `initial-version` once a release exists,
so the setting was removed on 2026-12-12, when the kit adopted
gh-repo-bootstrapper v0.29.0, whose template does not set it.

Set when it went public, on 2026-10-27:

- branch protection on `main`: the `validate-title`, `tests` and
  `public-content` checks, conversation resolution, and admins included;
- private vulnerability reporting on GitHub,
- gh-repo-bootstrapper's `bootstrap.py --configure-only`: the Actions
  policy, with fork pull request approval for all outside contributors,
  secret scanning, push protection and CodeQL default setup (Dependabot
  alerts were already on);
- by hand, Dependabot malware alerts on, and the auto-triage preset that
  dismisses low-impact alerts for development-scoped dependencies off.

Added later the same day: a *Code scanning* ruleset on the default branch,
with no bypass, so a merge waits for CodeQL's results and is blocked by a
security alert of medium severity or higher, or by an error-level alert.

The one target repository installed from the original repository, whose
lock named a commit outside this repository's history, was reinstalled
from v0.1.0 on 2026-10-27.

### Settings in a repository file (2026-10-26)

Every `KIT_*` setting can now be a line of `.github/gh-agent-kit.yml`,
read from the default branch, as well as a repository variable; a variable
wins (`docs/setup.md`, *The settings file*). Each workflow gained a
`settings` job ahead of its main job. On 2026-10-27 this repository's
three settings moved from variables into the file with the same values
(`KIT_REVIEW_MODE: push`, `KIT_SECURITY_SCAN: open`,
`KIT_ISSUE_TRIAGE: on`), and the operator deleted the variables the same
day. Two target repositories moved the same way on
2026-10-27, with their variables deleted; the others add the file by hand
when the kit is installed there (`docs/setup.md`, *The settings file*).
Still to do: confirm on a real run that a switched-off workflow's run no
longer reads as a successful review in the review's skip steps.

On 2026-10-28 this repository's review, scan and triage moved to OpenCode
Go, on its default model `deepseek-v4.1-flash`: `KIT_REVIEW_PROVIDER`,
`KIT_SECURITY_PROVIDER` and `KIT_TRIAGE_PROVIDER` are `opencode-go` and
`KIT_REVIEW_MAX_TURNS` is 120 in `.github/gh-agent-kit.yml`. The operator
added the `OPENCODE_API_KEY` secret that day; `ANTHROPIC_API_KEY` stays
set, unused while the providers are `opencode-go`.

The same day every review on Go reached the 30-minute job limit with no
verdict, in this repository and the target repositories, while scans
passed. Replayed locally, DeepSeek V4.1 Flash under Claude Code thought
10,000 to 34,000 tokens a turn, and lower effort or thinking switched off
did not bring it under the limit; in OpenCode's CLI the same review took
about 7 minutes, and the scan 87 seconds against Claude Code's 3 minutes 41
seconds. On the operator's decision (2026-10-28) the review, the scan and
triage now run in OpenCode's CLI whenever their provider is `opencode-go`,
unless `KIT_REVIEW_RUNNER`, `KIT_SECURITY_RUNNER` or `KIT_TRIAGE_RUNNER`
says `claude-code`, and the docs recommend against running Go models in
Claude Code (`docs/setup.md`, *OpenCode Go* and *OpenCode CLI*). This
repository's settings name only the providers, so its own review, scan and
triage move to OpenCode's CLI once that change is on `main`. The same work
found that OpenCode 1.19.3 imports a checkout's plugins even with the
project's configuration turned off, so each OpenCode run now removes the
checkout's OpenCode configuration first. A repository that set an effort
level on Go for Claude Code may need to change it when it updates: on
OpenCode's runner it must be one of the model's variants, and DeepSeek V4.1
Flash has no `medium` or `xhigh` (`docs/setup.md`, *OpenCode CLI*); no
target repository's settings file set one on 2026-10-28. The first two
scans on OpenCode on GitHub's runners (2026-10-28, on the pull request that
made this change) failed: one ended after 25 steps and 8 minutes without
the structured answer, and Go refused the next one's first request, which
forced a tool call. The scan and the verification now ask OpenCode for no
structured output: the model answers in JSON text, which the workflow
checks against the schema and asks for again when it does not fit
(`docs/setup.md`, *OpenCode CLI*). After that change the scan there
completed in 8 minutes 44 seconds and 25 steps, with no answer asked for
again. The first review on OpenCode there, on the same pull request, took
9 minutes 28 seconds and 39 steps. Not yet seen there: a verification of
candidate findings on OpenCode (that scan found none).

The first triage on OpenCode there (2026-10-28, after v0.4.0) ended on
Go's capacity refusal, as four scans in two target repositories did that
evening when ten runs started within a minute; the next triage completed.
The OpenCode runs now carry on in the same session after such a refusal,
print OpenCode's log when they fail, and triage puts `.git` back after its
run as the review and the scan do (`docs/setup.md`, *OpenCode CLI*). A
replay of the refusal against the pinned CLI (2026-10-29) showed its five
retries in the log; runs on GitHub carried on after a refusal on
2026-10-29 (below).

On 2026-10-29, v0.4.1's carry-on kept four of ten simultaneous runs going
(five repositories, a review and a scan each), and six failed on a fourth
refusal about five minutes after their first; re-runs with two or three
runs going were refused too, in one repository, and a long review that
made progress between refusals still failed on its fourth (#33). The
carry-on now waits 60, 120 and 180 s for refusals in a row, starts the
row again after a served step, and goes on while the job's time limit
allows (`docs/setup.md`, *OpenCode CLI*). Not yet seen on GitHub: a run
that outlasts such a spell.

### Security scan on the pinned CLI (2026-10-23)

The operator chose to replace `anthropics/claude-code-security-review` with
a scan on the kit's pinned Claude Code CLI: the action's filter calls a
retired model on every run, and its own CLI (2.1.197, held back by Node 18)
rejects current models such as `claude-opus-5-5`. `security-scan.yml` now
runs a scan and a verification run that follow `github-security-scan`, with
no MCP server and no GitHub access for the model. In the same change triage
became opt-in, like the other switches (`KIT_ISSUE_TRIAGE=on`): every
installed repository needs that variable set before it updates, or triage
stops (this one has it, 2026-10-23). Measured once: a scan with no
candidates cost $0.36 (on the pull request that made this change). Not yet
measured: the verification's cost, and how often it drops a real finding. On
the operator's ask (2026-10-23) the scan now defaults to effort `xhigh` on
the Anthropic API, for the scan and the verification; on OpenCode Go it
still passes no effort. Tested on 2026-10-27: the pinned CLI then sends
its own default, `high` for Go's DeepSeek V4.1 Flash, and no level had a
consistent effect on that model (`docs/setup.md`, *OpenCode Go*). In
OpenCode's CLI, the default on Go since 2026-10-28, no level is sent, so
DeepSeek runs at its own default, `high`. The cost of an
`xhigh` scan is not measured yet either.

### OpenCode Go provider (2026-10-23, updated 2026-10-26)

`KIT_REVIEW_PROVIDER` and `KIT_SECURITY_PROVIDER` can run the review and
the scan on an OpenCode Go model through the same CLI
(`docs/setup.md`, *OpenCode Go*). On 2026-10-25 four Go models replayed 12
reviews and 9 scans against Opus 5.5
([report](reports/2026-10-25-review-models.md)); both Go defaults are now
`deepseek-v4.1-flash`, the only one that fit Go Plus at the measured
volume. The operator keeps this repository on Opus. Still open: OpenCode's
terms bar "processes that run or are activated while you are not logged
into the Services" while Go's docs say nothing about CI, which is the
operator's call; and Go's endpoint table lists DeepSeek V4.1 Flash only on
the OpenAI-style endpoint, though it answers on the Anthropic one.

On the operator's ask (2026-10-26) `KIT_TRIAGE_PROVIDER` does the same for
triage, defaulting to `deepseek-v4.1-flash` on Go. It is the closest of the
three Go models backtested for triage, short only on priority: one level
high in 17 of 63 runs (`docs/reports/2026-10-25-triage-deepseek.md`).
Qwen3.8 Flash and MiniMax M3.1 Flash also missed the type bar and left
issues untriaged (`docs/reports/2026-10-26-triage-go-models.md`).
`KIT_TRIAGE_RUNNER=opencode` (the default on Go since 2026-10-28) runs
triage in OpenCode's own CLI (1.19.3), which also reaches Go models Claude
Code cannot (`docs/setup.md`, *OpenCode CLI*). Tried once (2026-10-26): a
sweep on DeepSeek V4.1 Flash through the workflow's run step, the kit's MCP
server and a stub `gh` read the skill, listed the eligible issue and
dispatched it, in 4 steps for $0.001. Not yet run: a single-issue triage on
OpenCode, and the triage backtest on it. The next step for triage on Go is
a priority note in the skill, re-tested on DeepSeek.

### Documentation and reports (2026-10-23)

The operator chose to keep long-form documentation in `docs/`, reviewed in
pull requests like the code, rather than in a GitHub Wiki, with dated
assessments in `docs/reports/` and a short summary in the README. A GitHub
Pages site for the reports was planned for once the repository went
public; on 2026-10-27 the operator dropped it, so the reports stay as
Markdown in `docs/reports/`. On 2026-10-28 `docs/reports/README.md` put
the four backtests side by side, with each model's results, cost and fit
on Go Plus, and the three Go reports gained a correction: with no level
set, Claude Code sent their models `high`, its default for a model it
does not know. On 2026-11-01 [a fifth
report](reports/2026-11-01-review-runner-endpoints.md) reran kit pull
request 23's review in both runners and on both of Go's endpoints: Claude
Code finished in under 6 minutes, so why it took 28 minutes or reached the
limit on 2026-10-28 is still open.

### Renamed to gh-agent-kit (2026-10-22)

The operator renamed the repository from github-agent-kit on 2026-10-22,
following gh-repo-bootstrapper's `gh-` pattern, and chose to rename the
lock and the licence directory with it (`.github/gh-agent-kit.lock`,
`.github/gh-agent-kit/`). `install.sh` and the update check read a
target's old lock until 2026-10-27, when that code was dropped: no target
still had one, and no release of this repository ever wrote it. The MCP
server keeps the name `agent-kit`.

GitHub redirects the old name, web and `git clone`, `fetch` and `push`
alike, until a new repository takes it, so never create one named
github-agent-kit; the docs and a target's lock do not rely on the redirect
([Renaming a repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository),
read 2026-10-22).

### Kit extracted from a private pilot (2026-10-22)

The workflows, MCP server, skills, label script and issue forms were extracted
from a pilot in a private repository of the maintainer's, with the MCP server
renamed to `agent-kit`. Set on 2026-10-22: the `ANTHROPIC_API_KEY` secret, the
`KIT_REVIEW_MODE` (`push`, `open` by 2026-10-23) and `KIT_SECURITY_SCAN`
(`open`) variables, and the labels from `sync-labels.sh`; the kit's workflows
review and scan this repository's pull requests. Added on 2026-10-22, aligned
with gh-repo-bootstrapper: the Apache-2.0 `LICENSE`, `CONTRIBUTING.md`,
`SECURITY.md` and `CODE_OF_CONDUCT.md` (the DCO sign-off and its `dco` check
were dropped on 2026-10-27, the operator's choice: the licence already covers
contributions). The install into the pilot repository is done. The reviewer
notes recorded on the pull request that added the kit were taken up in one
follow-up pull request. The kit's original repository stays private; the
public kit is a new repository (*Public release* above).

## 2026-12-29 · Agent tooling refresh

Adopt [gh-repo-bootstrapper v0.31.7](https://github.com/bydradev/gh-repo-bootstrapper/releases/tag/v0.31.7) for the generated agent guidance,
review and verification skills, branch protection runbook and PR title check.
The files listed in the kit manifest retain their current versions.

## Hosted security scan stall recovery (2026-12-30)

- [#135](https://github.com/bydradev/gh-agent-kit/issues/135) adds a
  watchdog to hosted scan and verification passes that stop completing model
  steps. The scan reserves time for verification and reporting before starting
  a fresh session. Read the [setup guide](setup.md#the-security-scan)
  for provider coverage and restart conditions.
