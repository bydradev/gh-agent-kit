## Review R1: Changes required

- **Reviewer:** OpenCode (deepseek-v4.1-flash)
Closes reviewed: none
Base reviewed: main at 1111111111111111111111111111111111111111
Title reviewed: feat: hold the posts to the check
Head reviewed: eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee

### Findings

| ID | Severity | Area | Where | Summary |
| --- | --- | --- | --- | --- |
| Codex R1-03 | P1 | Security | `src/check.ts:10` | Codex's finding, still open |
| R1-01 | P2 | Tests | `tests/check.test.ts:238` | The env check fails on macOS |

- **Codex R1-04 P2 Privacy** · `src/log.ts:3` · Codex's second finding.
- Codex R1-05 P1 Reliability: restated from Codex's review.
- **R1-02 P3 Docs** · `docs/check.md:4` · duplicates Codex **R1-06 P1 Security**
- **R1-03 P3 Docs** · `docs/check.md:9` · same root cause as Codex's **R1-07 P1**

### Earlier findings

| ID | Severity | Status | Note |
| --- | --- | --- | --- |
| Codex R1 security (inline r123) | P2 | Fixed | Hidden in the new head. |

### Coverage

Checked: security, tests.

### Limits

None.
