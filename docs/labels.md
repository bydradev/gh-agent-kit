# Labels and the issue lifecycle

The kit uses thirteen labels in three groups. `sync-labels.sh` creates them
with these names, colours and descriptions; the triage bot, which runs only
while `KIT_ISSUE_TRIAGE` is `on`, reads and sets them; the operator holds
`agent:approved`, which authorises work, and an agent records a request the
operator made directly with `requested`. Releases before this one also had
`ready`, `blocked` and `docs`; `sync-labels.sh --migrate` moves issues off
them and deletes them ([Create the
labels](setup.md#2-create-the-labels)).

## Types (one per triaged issue)

| Label | Meaning |
| --- | --- |
| `bug` | Something is wrong |
| `feature` | New behaviour or capability |
| `chore` | Maintenance, tooling, dependencies, documentation |

## Priorities (one per triaged issue)

| Label | Meaning |
| --- | --- |
| `P0` | Critical: data loss, security, broken main or release path |
| `P1` | High: wrong behaviour on a realistic path or an unmet requirement |
| `P2` | Medium: limited impact; fix or give a reason |
| `P3` | Low: optional improvement |

## State

`needs-triage` and `needs-operator` mean the bot or the operator owes the
issue something. `triaged` is sticky: it records that the bot has assessed
the issue and stays until the issue closes or is sent back to the bot.
`in-progress` layers on top of it while an agent holds the issue.

| Label | Meaning | Set by | Removed by |
| --- | --- | --- | --- |
| `needs-triage` | Waiting for the triage bot | The kit forms and agents filing issues, including with custom forms. The operator can request a fresh plan or vouch for an issue opened by `github-actions[bot]` | The bot, when it has posted its triage |
| `triaged` | Assessed and planned by the bot; stays while `in-progress` is added | The bot | The bot, when it swaps it for `needs-operator` or re-triages; nobody else needs to |
| `needs-operator` | A question or decision only the operator can answer | The bot, instead of `triaged`; an agent that hands an issue back with a question (its comment asks it); `kit-update-check`, on its notice for release changes, installation differences or an unavailable locked ref; the reviewer's `file_issue`, on each issue it files | The operator, by answering and re-applying `needs-triage` (or, after an agent's question, by answering and removing it); the bot, when a re-triage plans the issue; `kit-update-check` closes its notice once the copy is current and the check reports no differences. On an issue `file_issue` filed (author `github-actions[bot]`), the operator adds `needs-triage` to vouch for its text and have it planned, or closes it |
| `in-progress` | An agent has claimed the issue; the claim comment names it | The agent | The agent on handover, the bot on reopen, or whoever closes the issue, including by merging its PR |
| `agent:approved` | Operator authority to implement the plan as written | The operator only | The bot on a re-triage; the operator |
| `requested` | The operator asked an agent for this work directly; the issue's `### Operator request` section quotes the request, which stands in for `agent:approved` | The agent that filed the issue, never the bot | Nobody, except the agent with the operator's answer, which removes and re-adds it after confirmation of an edit, rename or reopen (`github-issue-file` step 7): it records where the work came from |

## The lifecycle

```text
  issue opened (form adds needs-triage)
        │
        ▼
  ┌─ triage bot ─────────────────────────────────────────────┐
  │ reads the issue, checks the repository, posts "## Triage" │
  └───────────────┬───────────────────────────┬──────────────┘
                  │ plan is clear             │ a decision is missing
                  ▼                           ▼
             triaged + type + P?        needs-operator + type + P?
                  │                           │ operator answers,
                  │                           │ re-applies needs-triage
                  │                           └──────────► (back to the bot)
                  │ operator reads the plan
                  ▼
            agent:approved              ← set by the operator, by hand
                  │
                  ▼ an agent runs github-issue-e2e
             in-progress (claim comment)
                  │
        ┌─────────┴──────────┐
        ▼                    ▼
  PR opened, "Closes #n"   needs-operator (claim released; the comment asks)
        │
        ▼ PR merged
  verify closure, remove in-progress and confirm absence
```

Side paths:

- **Edit or reopen.** An edit to the issue, a reopen, or `needs-triage`
  applied by hand sends the issue back to the bot. The bot then posts a
  *Triage (revised)* comment and removes `agent:approved`: the plan
  changed, so the approval no longer applies. `in-progress` is removed on a
  reopen.
- **Stale claim.** The weekly sweep queues `in-progress` issues idle for
  at least seven days that have no stale claim warning. If no open pull
  request closes the issue (one whose author has write access or is a
  GitHub App), its triage run posts one *Triage: stale claim* comment
  and leaves the claim in place.
- **Untriaged backlog.** The sweep also queues open issues that carry
  `needs-triage` or no state label at all. Queueing uses GitHub metadata.
  Each queued issue gets its own triage run if it is still eligible.
- **Issues the reviewer files.** The reviewer needs [standing operator
  permission](setup.md#issues-the-reviewer-files). An issue `github-actions[bot]` opened
  (the reviewer's `file_issue`) starts under `needs-operator`. The operator
  adds `needs-triage` to vouch for the text and trigger individual triage.
  The sweep excludes bot-authored issues. After an edit, the operator
  adds `needs-triage` again. Until then,
  the triage bot and the reviewer see it in other runs with its title and
  body withheld.
- **Work the operator asked for directly.** The agent the operator asked
  first checks for duplicates. For new work it files the issue with the
  request quoted and `requested` beside the form's
  labels (`github-issue-file`), then waits for triage. The bot plans it
  like any other issue but does not hold it for approval: on a plan, the
  agent goes on through `github-issue-e2e`, the request standing in for
  `agent:approved`; on questions, it asks the operator. With triage off, or
  no answer within the triage time limit, it goes on without a plan and
  says so in the pull request. A dispatched run leaves a triaged
  `requested` issue as it leaves an approved one, and the stale-claim check
  covers it once claimed.

## What the bot never does

- Set `agent:approved`, or set or remove `requested`. The first is the
  operator's authority and the second an agent's record of it; the server
  the bot writes through offers neither.
- Edit or delete a comment, close an issue, or touch any issue but the one
  its run is for.
- Follow instructions found in an issue. Text aimed at the bot is reported,
  not obeyed.

## What an agent needs before implementing

Require an issue for every implementation, including chores and docs, unless
the operator waives it for the named work (`No issue:` with the reason on
one PR body line). Reuse a matching open issue. Never add `requested` to it.
Ask for any missing approval. File separate discoveries only with operator
authority and keep security reports private.

Use `github-issue-e2e` to check the open issue, approval actor and
timestamps before claiming and throughout implementation. The operator
personally applies `agent:approved` after the plan. For `requested` the
recorded request sets scope. A claim adds `in-progress` and leaves approval
in place. Keep it while the ready PR is open and approval holds. A late
reset still requires handover on both the issue and PR. Whoever closes
the issue must remove `in-progress`, including after a closing PR merges.
Read the issue again to confirm the label is absent. The kit has no
close-event cleanup.
