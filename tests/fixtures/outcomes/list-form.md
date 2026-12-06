## Review R1: Changes required

- **Reviewer:** Claude Code (claude-opus-5-5)
Closes reviewed: #12
Base reviewed: main at 1111111111111111111111111111111111111111
Title reviewed: feat: add the export
Head reviewed: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

- **Reviewed:** `aaaaaaa` against `main` at `1111111`
- **Mode:** initial review (R1)

### Findings

- **R1-01 P1 Reliability** · `lib/sync.ts:88-104` · introduced, high.
  When the older request finishes last, it replaces the current total.
- **R1-02 P2 Tests** · `tests/sync.test.ts` · introduced, high.
  No test covers the stale write.

### Coverage

Checked: correctness, tests. R1-01 is traced end to end.

### Limits

- R1-02 assumes the suite runs on Linux.

### Questions and notes

- R1-Q1: Is the export meant to be public?
