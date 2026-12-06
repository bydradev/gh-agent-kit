## Review R3: Changes required

- **Reviewer:** OpenCode (deepseek-v4.1-flash)
Closes reviewed: #55
Base reviewed: main at 1111111111111111111111111111111111111111
Title reviewed: feat: hold the posts to the check
Head reviewed: ffffffffffffffffffffffffffffffffffffffff

### Findings

| ID | Severity | Area | Where | Summary |
| --- | --- | --- | --- | --- |
| R3-01 | P1 | Privacy | `src/server.ts:279-284` | A confirmed name can reach the job log |
| R3-02 | P2 | Tests | `tests/guard.test.ts:238` | The env check fails on macOS |

#### R3-01 P1 Privacy: a confirmed name can reach the job log

- **Trigger:** a trusted comment asks the reviewer to test a name.

#### R3-02 P2 Tests: the env check fails on macOS

- **Trigger:** `node --test` on macOS.

- **R3-03 P3 Docs** · `docs/setup.md:12` · introduced, medium.
  The new setting is not documented.
- **R1-02 P2 Tests** · restated: still open from R1.

```markdown
- **R3-09 P0 Example** · a finding inside a code block is not one.
```

### Earlier findings

| ID | Severity | Status | Note |
| --- | --- | --- | --- |
| R1-02 | P2 | Open | The fix does not remove the trigger. |
| R2-01 | P3 | Superseded | The code was rewritten. |

### Acceptance criteria

- AC1 Met, except R3-01 (P1): `src/server.ts`.

### Coverage

Checked: privacy, tests, docs.

### Limits

- R3-02 is not exercised by CI.
