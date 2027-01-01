---
name: public-content-check
description: >-
  Use before committing, pushing, posting or editing GitHub content, or
  merging a PR. Apply this repository's publication rules when reviewing
  PR titles, bodies, commits and files, and run the local checker before
  publication, including on the exact squash message.
---

# Public repository content

This narrows *Commits* and *Pull requests*. Keep private details out of
files, commits, issues, PRs, comments and release notes. Follow the task's
limits on naming other repositories.

- Omit session, project and thread IDs, `Claude-Session:` trailers and all
  claude.ai links except `https://claude.ai/code`.
- Keep `Co-Authored-By:` with `ID+login@users.noreply.github.com` or the
  tool's `noreply@` address. Never use a personal or harness-supplied
  account address. Use only noreply addresses, `example.com` for examples,
  and the exact exception below. URL user information is distinct from email.
- Omit local, project-storage and scratch paths. Example paths use `you`
  (`/Users/you/`). Cite reports only by public repository paths.
- Only PR bodies may open with the harness attribution block (hidden
  `claude-projects-attribution` marker and “Requested by” line). Check the
  exact squash message with that block removed, including title, body and
  applicable trailers.

Run `node .github/scripts/public-content.mjs` before publication.
Reword findings and rerun. Never bypass or weaken this check.

| Before | Arguments |
| --- | --- |
| Commit or other text, including comments and the final squash | `--text=<file>` |
| Push | `--range=origin/main..HEAD --files=origin/main..HEAD` |
| PR or issue | `--title=<title>` and `--pr-body=<file>` (issue body uses `--text=<file>`) |

`--files` checks added lines except in the checker and its tests. The
`public-content` workflow checks PRs and pushes to `main` after publication.
Neither ships to targets. Keep checker changes in sync with the
bootstrapper's `check_public_content.py`.

The sole additional email and sign-off exception is this literal
`Signed-off-by:` line, standalone with exact case and spacing (LF or CRLF).
It proves no identity and exempts no surrounding content in any checked text.

```text
Signed-off-by: dependabot[bot] <support@github.com>
```
