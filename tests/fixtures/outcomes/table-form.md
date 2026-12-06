## Review R1: Changes required

- **Reviewer:** OpenCode (deepseek-v4.1-flash)
Closes reviewed: none
Base reviewed: main at 1111111111111111111111111111111111111111
Title reviewed: fix: keep the cursor on reload
Head reviewed: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

### Findings

| ID | Severity | Area | Where | Summary |
| --- | --- | --- | --- | --- |
| R1-01 | P1 | CI and workflows | `.github/workflows/ci.yml:12` | The check passes when the settings job fails |
| R1-02 | P2 | Correctness | `src/cursor.ts:40` | An emphasised reason is not recognised |
| R1-03 | P3 | Docs | `README.md:9` | The documented port is not the one used |

### Coverage

Checked: correctness, CI and workflows, docs.

### Limits

None.
