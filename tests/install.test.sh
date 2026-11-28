#!/usr/bin/env bash
# Tests for install.sh against scratch targets, from a scratch clone of this
# repository (install.sh refuses uncommitted kit files, so it runs from
# committed history: commit before running locally; CI checks out with full
# history).
#
#   bash tests/install.test.sh
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

failures=0
passes=0
current=""
it() { current=$1; }
ok() { passes=$((passes + 1)); }
fail() {
  failures=$((failures + 1))
  echo "not ok - $current: $*" >&2
}
check() { if "$@"; then ok; else fail "$*"; fi; }
contains() { grep -qF -- "$2" "$1"; }

# The kit as committed, with full history.
kit="$work/kit"
git clone -q --no-hardlinks "$repo" "$kit"
git -C "$kit" checkout -q "$(git -C "$repo" rev-parse HEAD)"
head=$(git -C "$kit" rev-parse HEAD)
manifest_paths() { sed -n '/^#/d; /^$/d; s/^seed //; p' "$kit/kit-manifest.txt"; }

n=0
# Sets t to a new git repository with only an AGENTS.md.
new_target() {
  n=$((n + 1))
  t="$work/target$n"
  mkdir -p "$t"
  git -C "$t" init -q -b main
  # An AGENTS.md like a bootstrapped repository's, for the block.
  printf '%s\n' "$agents_md" > "$t/AGENTS.md"
}
agents_md='# Working in this repo

## Project specifics

### Ours

A rule.'
install() { "$kit/install.sh" "$@" > "$work/out" 2>&1; }
# A path's permission bits in octal, with GNU stat (Linux) or BSD stat (macOS).
mode_of() { stat -c %a -- "$1" 2>/dev/null || stat -f %Lp -- "$1"; }
# The installer's temporary files anywhere in the target, which none of its
# runs, failed or not, leaves behind.
temp_files() { find "$1" -path "$1/.git" -prune -o -name '.gh-agent-kit.*' -print; }

it "a fresh install copies every manifest file and writes the lock"
new_target
check install "$t"
while IFS= read -r p; do
  check cmp -s "$kit/$p" "$t/$p"
done < <(manifest_paths)
check test -x "$t/.github/scripts/sync-labels.sh"
check contains "$t/.github/gh-agent-kit.lock" '"source": "github.com/bydradev/gh-agent-kit",'
check contains "$t/.github/gh-agent-kit.lock" "\"ref\": \"$head\","
check contains "$t/.github/gh-agent-kit.lock" '"dirty": false,'
check contains "$t/.github/gh-agent-kit.lock" '"seeds": [".github/security-review-instructions.md"],'
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "kit",'

it "a fresh install gives scripts 0755 and every other kit file and the lock 0644"
while IFS= read -r p; do
  case "$p" in
    *.sh) check test "$(mode_of "$t/$p")" = 755 ;;
    *) check test "$(mode_of "$t/$p")" = 644 ;;
  esac
done < <(manifest_paths)
check test "$(mode_of "$t/.github/scripts/sync-labels.sh")" = 755
check test "$(mode_of "$t/.github/scripts/mcp-server.mjs")" = 644
check test "$(mode_of "$t/.github/gh-agent-kit.lock")" = 644
check test -z "$(temp_files "$t")"

it "a second install changes nothing, the lock included"
cp "$t/.github/gh-agent-kit.lock" "$work/lock.before"
check install "$t"
check cmp -s "$work/lock.before" "$t/.github/gh-agent-kit.lock"
check contains "$work/out" "unchanged  .github/gh-agent-kit.lock"
check test -z "$(grep -E '^(updated|added|linked|removed|wrote) ' "$work/out")"

it "a seed file is the target's own; any other kit file is replaced"
echo "our rules" > "$t/.github/security-review-instructions.md"
echo "edited" >> "$t/.github/workflows/pr-review.yml"
chmod -x "$t/.github/scripts/sync-labels.sh"
check install "$t"
check contains "$work/out" "kept       .github/security-review-instructions.md"
check test "$(cat "$t/.github/security-review-instructions.md")" = "our rules"
check cmp -s "$kit/.github/workflows/pr-review.yml" "$t/.github/workflows/pr-review.yml"
check test -x "$t/.github/scripts/sync-labels.sh"

it "a hard link to a kit file keeps its old content"
new_target
check install "$t"
echo "edited" >> "$t/.github/workflows/pr-review.yml"
ln "$t/.github/workflows/pr-review.yml" "$work/hardlink"
check install "$t"
check contains "$work/hardlink" "edited"

it "the installer refuses a bad target"
check test "$(install "$work/missing"; echo $?)" = 2
mkdir -p "$work/plain"
check test "$(install "$work/plain"; echo $?)" = 2
check contains "$work/out" "is not a git repository"
check test "$(install "$kit"; echo $?)" = 2
check contains "$work/out" "the target is this clone"

it "a subdirectory of a target installs at its top"
new_target
mkdir -p "$t/sub/dir"
check install "$t/sub/dir"
check test -f "$t/.github/gh-agent-kit.lock"
check test ! -e "$t/sub/dir/.github"

it "a symlink or non-file on a managed path is refused before anything is written"
new_target
mkdir -p "$work/elsewhere" "$t/.github"
ln -s "$work/elsewhere" "$t/.github/workflows"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "is a symlink"
check test -z "$(ls -A "$work/elsewhere")"
check test ! -e "$t/.github/scripts"
new_target
mkdir -p "$t/.github/workflows/pr-review.yml"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "exists and is not a regular file"
check test ! -e "$t/.github/scripts"
new_target
mkdir -p "$t/.github"
ln -s "$work/elsewhere/lock" "$t/.github/gh-agent-kit.lock"
check test "$(install "$t"; echo $?)" = 2
check test ! -e "$work/elsewhere/lock"

it "a dirty kit clone is refused, or recorded with KIT_ALLOW_DIRTY=1"
new_target
echo "# local" >> "$kit/.github/workflows/pr-review.yml"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "uncommitted changes to kit files"
check test ! -e "$t/.github"
check env KIT_ALLOW_DIRTY=1 "$kit/install.sh" "$t" > "$work/out" 2>&1
check contains "$t/.github/gh-agent-kit.lock" '"dirty": true,'
git -C "$kit" checkout -q -- .github/workflows/pr-review.yml

it "skills are linked into a real .claude/skills, and a link of the target's own stays"
new_target
mkdir -p "$t/.claude/skills"
ln -s ../../elsewhere "$t/.claude/skills/github-issue-e2e"
check install "$t"
check test "$(readlink "$t/.claude/skills/github-pr-review")" = "../../.agents/skills/github-pr-review"
check test "$(readlink "$t/.claude/skills/github-issue-e2e")" = "../../elsewhere"
check contains "$work/out" "kept       .claude/skills/github-issue-e2e (not the kit's symlink"

it "a target without .claude/skills gets the directory and the links"
new_target
check install "$t"
check test -d "$t/.claude/skills"
check test ! -L "$t/.claude/skills"
check test "$(readlink "$t/.claude/skills/github-pr-review")" = "../../.agents/skills/github-pr-review"
check test -f "$t/.claude/skills/github-issue-triage/SKILL.md"
check contains "$work/out" "added      .claude/skills"
check grep -qx ".claude/skills/github-pr-review" "$work/out"
check install "$t"
check test -z "$(grep -E '^(added|linked) ' "$work/out")"

it "a .claude that is a file or a symlink is left alone, and the install goes on"
new_target
echo "not a directory" > "$t/.claude"
check install "$t"
check test "$(cat "$t/.claude")" = "not a directory"
check contains "$work/out" "kept       .claude/skills (not a directory"
check test -f "$t/.agents/skills/github-pr-review/SKILL.md"
new_target
mkdir "$t/.claude"
echo "not a directory" > "$t/.claude/skills"
check install "$t"
check test "$(cat "$t/.claude/skills")" = "not a directory"
check contains "$work/out" "kept       .claude/skills (not a directory"
check test -f "$t/.github/gh-agent-kit.lock"
new_target
mkdir -p "$work/claude-elsewhere"
ln -s "$work/claude-elsewhere" "$t/.claude"
check install "$t"
check test -z "$(ls -A "$work/claude-elsewhere")"
check contains "$work/out" "kept       .claude/skills (a symlink"

# Every path in a target with its mode, size, time and checksum, so a check
# can show that nothing was written.
snapshot() {
  (cd "$1" && find . -path ./.git -prune -o -print | LC_ALL=C sort | while IFS= read -r f; do
    ls -ld -- "$f"
    if [ -f "$f" ] && [ ! -L "$f" ]; then cksum < "$f"; fi
  done)
}
check_mode() { "$kit/install.sh" --check "$@" > "$work/out" 2>&1; }

it "--check on a current target exits 0 and writes nothing"
new_target
mkdir -p "$t/.claude/skills"
check install "$t"
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 0
check contains "$work/out" "Check: the target is current"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"

it "--check on an empty target exits 1, lists the install and writes nothing"
new_target
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "added      .github/workflows/pr-review.yml"
check contains "$work/out" "added      .claude/skills"
check contains "$work/out" "linked     .claude/skills/github-pr-review"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check contains "$work/out" "nothing was written"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"

it "--check reports an edited file and a lost exec bit without fixing them"
new_target
check install "$t"
echo "edited" >> "$t/.github/workflows/pr-review.yml"
chmod -x "$t/.github/scripts/sync-labels.sh"
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "updated    .github/workflows/pr-review.yml"
check contains "$work/out" "updated    .github/scripts/sync-labels.sh (made executable)"
check contains "$work/out" "make the 2 change(s) above"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
check install "$t"
check contains "$work/out" "updated    .github/scripts/sync-labels.sh (made executable)"
check test -x "$t/.github/scripts/sync-labels.sh"

it "keeps an existing directory's mode, and --check agrees"
new_target
check install "$t"
chmod 0700 "$t/.github/workflows"
check test "$(check_mode "$t"; echo $?)" = 0
check install "$t"
check test "$(mode_of "$t/.github/workflows")" = 700

# chmod stand-ins, put first on the PATH of one install: bsd behaves like
# macOS's chmod, which reads a "--" after the mode as a file name, so the
# BSD behaviour is checked on Linux too; fail always fails.
real_chmod=$(command -v chmod)
mkdir -p "$work/bsd" "$work/fail"
cat > "$work/bsd/chmod" <<EOF
#!/usr/bin/env bash
i=1
while [ "\$i" -le "\$#" ]; do
  case "\${!i}" in --) i=\$((i + 1)); break ;; -*) i=\$((i + 1)) ;; *) break ;; esac
done
for a in "\${@:i+1}"; do
  if [ "\$a" = -- ]; then echo "chmod: --: No such file or directory" >&2; exit 1; fi
done
exec "$real_chmod" "\$@"
EOF
printf '#!/bin/sh\necho "chmod: failed" >&2\nexit 1\n' > "$work/fail/chmod"
"$real_chmod" 0755 "$work/bsd/chmod" "$work/fail/chmod"
with_chmod() { local dir=$1; shift; PATH="$dir:$PATH" "$kit/install.sh" "$@" > "$work/out" 2>&1; }

it "the BSD chmod stand-in rejects a \"--\" after the mode, as macOS's does"
echo x > "$work/modefile"
check test "$(PATH="$work/bsd:$PATH" chmod 0644 -- "$work/modefile" 2>/dev/null; echo $?)" = 1
check test "$(PATH="$work/bsd:$PATH" chmod 0600 "$work/modefile"; echo $?)" = 0
check test "$(mode_of "$work/modefile")" = 600

it "with BSD chmod, an install writes the kit files and the lock with their modes"
new_target
check with_chmod "$work/bsd" "$t"
check test -z "$(grep -F 'chmod:' "$work/out")"
check test "$(mode_of "$t/.github/scripts/sync-labels.sh")" = 755
check test "$(mode_of "$t/.github/scripts/mcp-server.mjs")" = 644
check test "$(mode_of "$t/.github/gh-agent-kit.lock")" = 644
check test -z "$(temp_files "$t")"
# A rewrite of the lock alone, every kit file being current.
check with_chmod "$work/bsd" --issue-forms=own "$t"
check test -z "$(grep -E '^(added|updated|linked|removed) ' "$work/out")"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "own",'
check test "$(mode_of "$t/.github/gh-agent-kit.lock")" = 644
check test -z "$(temp_files "$t")"
check with_chmod "$work/bsd" "$t"
check contains "$work/out" "unchanged  .github/gh-agent-kit.lock"

it "a chmod failure stops the install and leaves no temporary file"
new_target
check test "$(with_chmod "$work/fail" "$t"; echo $?)" = 1
check test ! -e "$t/.github/gh-agent-kit.lock"
check test -z "$(temp_files "$t")"
new_target
check install "$t"
cp "$t/.github/gh-agent-kit.lock" "$work/lock.before"
check test "$(with_chmod "$work/fail" --issue-forms=own "$t"; echo $?)" = 1
check contains "$work/out" "chmod: failed"
check cmp -s "$work/lock.before" "$t/.github/gh-agent-kit.lock"
check test -z "$(temp_files "$t")"

it "--check exits 2 where an install would be refused, and on bad arguments"
new_target
mkdir -p "$t/.github"
ln -s "$work/elsewhere" "$t/.github/workflows"
check test "$(check_mode "$t"; echo $?)" = 2
check contains "$work/out" "is a symlink"
check test "$(check_mode "$t" extra; echo $?)" = 2
check contains "$work/out" "usage:"
check test "$("$kit/install.sh" --check > "$work/out" 2>&1; echo $?)" = 2
new_target
check test "$(check_mode --issue-forms=yes "$t"; echo $?)" = 2
check contains "$work/out" "usage:"
check test "$(install --force "$t"; echo $?)" = 2
check test ! -e "$t/.github"

forms=(.github/ISSUE_TEMPLATE/bug.yml .github/ISSUE_TEMPLATE/task.yml .github/ISSUE_TEMPLATE/config.yml)

it "--issue-forms=own leaves the target's forms alone, and the lock keeps the choice"
new_target
mkdir -p "$t/.github/ISSUE_TEMPLATE"
echo "ours" > "$t/.github/ISSUE_TEMPLATE/config.yml"
echo "ours" > "$t/.github/ISSUE_TEMPLATE/bug_report.yml"
check install --issue-forms=own "$t"
check test "$(cat "$t/.github/ISSUE_TEMPLATE/config.yml")" = "ours"
check test "$(cat "$t/.github/ISSUE_TEMPLATE/bug_report.yml")" = "ours"
check test ! -e "$t/.github/ISSUE_TEMPLATE/bug.yml"
check test ! -e "$t/.github/ISSUE_TEMPLATE/task.yml"
for p in "${forms[@]}"; do
  check contains "$work/out" "skipped    $p (the target keeps its own issue forms)"
  check test -z "$(grep -F "\"$p\"" "$t/.github/gh-agent-kit.lock")"
done
check cmp -s "$kit/.github/workflows/pr-review.yml" "$t/.github/workflows/pr-review.yml"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "own",'
check contains "$work/out" "issue forms own)"
# Without the flag, a later install and --check follow the lock.
check test "$(check_mode "$t"; echo $?)" = 0
check contains "$work/out" "skipped    .github/ISSUE_TEMPLATE/bug.yml"
check install "$t"
check test ! -e "$t/.github/ISSUE_TEMPLATE/bug.yml"
check test "$(cat "$t/.github/ISSUE_TEMPLATE/config.yml")" = "ours"
check contains "$work/out" "unchanged  .github/gh-agent-kit.lock"
# --issue-forms=kit installs the kit's forms again, over the target's own.
check test "$(check_mode --issue-forms=kit "$t"; echo $?)" = 1
check contains "$work/out" "added      .github/ISSUE_TEMPLATE/bug.yml"
check contains "$work/out" "updated    .github/ISSUE_TEMPLATE/config.yml"
check install --issue-forms=kit "$t"
for p in "${forms[@]}"; do
  check cmp -s "$kit/$p" "$t/$p"
  check contains "$t/.github/gh-agent-kit.lock" "\"$p\""
done
check test "$(cat "$t/.github/ISSUE_TEMPLATE/bug_report.yml")" = "ours"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "kit",'

it "switching an install to its own forms removes none of the kit's and adds none back"
new_target
check install "$t"
rm "$t/.github/ISSUE_TEMPLATE/bug.yml" "$t/.github/ISSUE_TEMPLATE/task.yml"
echo "ours" > "$t/.github/ISSUE_TEMPLATE/config.yml"
snapshot "$t" > "$work/before"
check test "$(check_mode --issue-forms=own "$t"; echo $?)" = 1
check contains "$work/out" "make the 1 change(s) above"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check test -z "$(grep -E '^(added|updated|removed) ' "$work/out")"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
check install --issue-forms=own "$t"
check test ! -e "$t/.github/ISSUE_TEMPLATE/bug.yml"
check test ! -e "$t/.github/ISSUE_TEMPLATE/task.yml"
check test "$(cat "$t/.github/ISSUE_TEMPLATE/config.yml")" = "ours"
check test -z "$(grep -F ISSUE_TEMPLATE "$t/.github/gh-agent-kit.lock")"

it "a lock whose issue_forms the installer cannot read is refused unless the flag decides"
new_target
check install "$t"
sed -i.bak 's/"issue_forms": "kit"/"issue_forms": "mine"/' "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
snapshot "$t" > "$work/before"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "the lock's issue_forms is not"
check test "$(check_mode "$t"; echo $?)" = 2
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
sed -i.bak 's/"issue_forms": "mine",/"issue_forms" : "own",/' "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
check test "$(install "$t"; echo $?)" = 2
check install --issue-forms=own "$t"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "own",'

# A later kit commit that drops a file and a seed from the manifest.
git -C "$kit" checkout -q -b dropped
sed -i.bak '/^\.github\/ISSUE_TEMPLATE\/config\.yml$/d; /^seed \.github\/security-review-instructions\.md$/d' "$kit/kit-manifest.txt"
rm -f "$kit/kit-manifest.txt.bak"
git -C "$kit" commit -q -am "drop a file and a seed"
dropped=$(git -C "$kit" rev-parse HEAD)

it "an update removes a file the kit dropped and keeps a dropped seed"
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
git -C "$kit" checkout -q "$dropped"
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "removed    .github/ISSUE_TEMPLATE/config.yml (no longer in the kit)"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
check install "$t"
check test ! -e "$t/.github/ISSUE_TEMPLATE/config.yml"
check contains "$work/out" "removed    .github/ISSUE_TEMPLATE/config.yml (no longer in the kit)"
check test -f "$t/.github/security-review-instructions.md"
check contains "$work/out" "kept       .github/security-review-instructions.md (a seed file the kit no longer ships"
check contains "$t/.github/gh-agent-kit.lock" "\"ref\": \"$dropped\","

it "with its own forms, a form the kit dropped stays"
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
git -C "$kit" checkout -q "$dropped"
check install --issue-forms=own "$t"
check test -f "$t/.github/ISSUE_TEMPLATE/config.yml"
check test -z "$(grep -E '^removed ' "$work/out")"
check test -f "$t/.github/ISSUE_TEMPLATE/bug.yml"

it "a lock whose ref is not in the clone's history removes nothing"
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
sed -i.bak "s/\"ref\": \"$head\"/\"ref\": \"$(printf '1%.0s' {1..40})\"/" "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
git -C "$kit" checkout -q "$dropped"
check install "$t"
check contains "$work/out" "is not in the history of this clone's commit"
check test -f "$t/.github/ISSUE_TEMPLATE/config.yml"
git -C "$kit" checkout -q "$head"

# The Work tracking block, as docs/agents-md-block.md holds it and as a
# target's AGENTS.md has it (outside fenced code is not checked here).
block_sed='/^<!-- gh-agent-kit:work-tracking:start -->$/,/^<!-- gh-agent-kit:work-tracking:end -->$/p'
kit_block() { sed -n "$block_sed" "$kit/docs/agents-md-block.md"; }
target_block() { sed -n "$block_sed" "$t/AGENTS.md"; }

it "the kit's docs hold one Work tracking block, which names the filing skill"
check test "$(kit_block | grep -c '^<!-- gh-agent-kit:work-tracking:')" = 2
check test -n "$(kit_block | grep -F 'github-issue-file')"

it "an install puts the block at the end of Project specifics, before the next section"
new_target
printf '%s\n\n## Later\n\nText.\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
check contains "$work/out" "added      AGENTS.md (Work tracking block)"
{ printf '%s\n\n' "$agents_md"; kit_block; printf '\n## Later\n\nText.\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"
check test "$(mode_of "$t/AGENTS.md")" = 644
check test -z "$(temp_files "$t")"

it "an install puts the block at the end of the file when Project specifics is last"
new_target
check install "$t"
{ printf '%s\n\n' "$agents_md"; kit_block; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a second install leaves the block as it is"
cp "$t/AGENTS.md" "$work/agents.before"
check install "$t"
check contains "$work/out" "unchanged  AGENTS.md (Work tracking block)"
check cmp -s "$work/agents.before" "$t/AGENTS.md"
check test "$(check_mode "$t"; echo $?)" = 0

it "an edited block is reported by --check, then replaced, and a subsection after it is kept"
sed -i.bak 's/^### Work tracking$/### Work tracking (edited)/' "$t/AGENTS.md"
rm -f "$t/AGENTS.md.bak"
printf '\n### Our additions\n\nAnother rule.\n' >> "$t/AGENTS.md"
cp "$t/AGENTS.md" "$work/agents.before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "updated    AGENTS.md (Work tracking block)"
check cmp -s "$work/agents.before" "$t/AGENTS.md"
check install "$t"
check contains "$work/out" "updated    AGENTS.md (Work tracking block)"
{ printf '%s\n\n' "$agents_md"; kit_block; printf '\n### Our additions\n\nAnother rule.\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "markers and headings inside fenced code do not count"
new_target
printf '%s\n\n```markdown\n<!-- gh-agent-kit:work-tracking:start -->\n## Project specifics\n<!-- gh-agent-kit:work-tracking:end -->\n```\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
check contains "$work/out" "added      AGENTS.md (Work tracking block)"
check test "$(grep -c '^## Project specifics$' "$t/AGENTS.md")" = 2
check test "$(tail -n 1 "$t/AGENTS.md")" = "<!-- gh-agent-kit:work-tracking:end -->"
check install "$t"
check contains "$work/out" "unchanged  AGENTS.md (Work tracking block)"

# skipped <AGENTS.md as written> <expected reason>: the install goes on
# and writes the kit's files, leaves AGENTS.md as it was, and says why;
# --check counts the missing block.
skipped() {
  new_target
  printf '%s\n' "$1" > "$t/AGENTS.md"
  cp "$t/AGENTS.md" "$work/agents.before"
  check install "$t"
  check contains "$work/out" "skipped    AGENTS.md (Work tracking block: $2"
  check cmp -s "$work/agents.before" "$t/AGENTS.md"
  check test -f "$t/.github/gh-agent-kit.lock"
  check test "$(check_mode "$t"; echo $?)" = 1
  check contains "$work/out" "skipped    AGENTS.md (Work tracking block: $2"
}

it "a target without the Project specifics heading, or with two, is skipped"
skipped "# Working in this repo" "no single \"## Project specifics\" heading"
skipped "$agents_md"$'\n\n## Project specifics' "no single \"## Project specifics\" heading"
skipped $'# Working in this repo\n\n```\n## Project specifics\n```' "no single \"## Project specifics\" heading"

it "a Work tracking section without the markers is skipped, not replaced"
skipped "$agents_md"$'\n\n### Work tracking\n\n- Our own line.' "a \"### Work tracking\" section without the kit's markers"

it "unpaired or misordered markers are skipped"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:start -->' "its markers are not one start followed by one end"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:end -->\n<!-- gh-agent-kit:work-tracking:start -->' "its markers are not one start followed by one end"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:start -->\n<!-- gh-agent-kit:work-tracking:end -->\n<!-- gh-agent-kit:work-tracking:start -->\n<!-- gh-agent-kit:work-tracking:end -->' "its markers are not one start followed by one end"

it "a fence closes only on its own kind and length, and a setext heading ends the section"
new_target
body=$'# W\n\n## Project specifics\n\n````md\n```\n## Not a heading\n````\n\nLater\n-----\n\nText.'
printf '%s\n' "$body" > "$t/AGENTS.md"
check install "$t"
{ printf '# W\n\n## Project specifics\n\n````md\n```\n## Not a heading\n````\n\n'; kit_block; printf '\nLater\n-----\n\nText.\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a multi-line setext heading gets the block before its first line"
new_target
printf '%s\n\nNext\nheading\n-------\n\nText.\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n' "$agents_md"; kit_block; printf '\nNext\nheading\n-------\n\nText.\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a setext heading indented up to three spaces ends the section, indented code does not"
new_target
printf '%s\n\n    code\n---\n\n   Later\n=====\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n    code\n---\n\n' "$agents_md"; kit_block; printf '\n   Later\n=====\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a line under a list item or a quote is no setext heading"
new_target
printf '%s\n\n- item one\n  continued\n---\n\n> quoted\nlazy\n---\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n- item one\n  continued\n---\n\n> quoted\nlazy\n---\n\n' "$agents_md"; kit_block; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "the rest of AGENTS.md keeps its bytes, its mode and a missing final newline"
new_target
printf '%s' "$agents_md" > "$t/AGENTS.md"
chmod 600 "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n' "$agents_md"; kit_block; } > "$work/expected"
printf '%s' "$(cat "$work/expected")" > "$work/expected.nonl"
check cmp -s "$work/expected.nonl" "$t/AGENTS.md"
check test "$(mode_of "$t/AGENTS.md")" = 600
check test "$(check_mode "$t"; echo $?)" = 0
check install "$t"
check contains "$work/out" "unchanged  AGENTS.md (Work tracking block)"

it "a fence left open in Project specifics is skipped"
skipped "$agents_md"$'\n\n```sh\nnpm test' "a fenced code block in \"## Project specifics\" is never closed"
skipped "$agents_md"$'\n\n```sh\nnpm test\n\n## Later\n\nText.' "a fenced code block in \"## Project specifics\" is never closed"

it "a broken block doc is refused before the target changes"
new_target
git -C "$kit" checkout -q "$head"
sed -i.bak '/^<!-- gh-agent-kit:work-tracking:end -->$/d' "$kit/docs/agents-md-block.md"
rm -f "$kit/docs/agents-md-block.md.bak"
snapshot "$t" > "$work/before"
check test "$(KIT_ALLOW_DIRTY=1 "$kit/install.sh" "$t" > "$work/out" 2>&1; echo $?)" = 2
check contains "$work/out" "docs/agents-md-block.md has no single block between its markers"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
git -C "$kit" checkout -q -- docs/agents-md-block.md

it "a target without AGENTS.md, or with a symlink there, is skipped"
new_target
rm "$t/AGENTS.md"
check install "$t"
check contains "$work/out" "skipped    AGENTS.md (Work tracking block: no AGENTS.md file"
check test ! -e "$t/AGENTS.md"
new_target
printf '%s\n' "$agents_md" > "$work/agents-elsewhere.md"
rm "$t/AGENTS.md"
ln -s "$work/agents-elsewhere.md" "$t/AGENTS.md"
check install "$t"
check contains "$work/out" "skipped    AGENTS.md (Work tracking block: no AGENTS.md file"
check test -L "$t/AGENTS.md"
check test "$(cat "$work/agents-elsewhere.md")" = "$agents_md"

it "a manifest path outside the target, absolute or with a space is refused before anything is written"
for bad in '../outside.txt' '/tmp/outside.txt' '.github/a b.txt' 'seed ../seeded.txt'; do
  path=${bad#seed }
  git -C "$kit" checkout -q -B unsafe "$head"
  # The file each path names exists from the kit (committed, or beside
  # the clone for one that climbs out of it), and the target sits a level
  # deeper than the clone, so only the refusal keeps the installer from
  # writing it.
  mkdir -p "$(dirname "$kit/$path")"
  echo planted > "$kit/$path"
  printf '%s\n' "$bad" >> "$kit/kit-manifest.txt"
  git -C "$kit" add -A
  git -C "$kit" commit -q -m "plant an unsafe manifest path"
  new_target
  mkdir -p "$work/deeper$n"
  mv "$t" "$work/deeper$n/"
  t="$work/deeper$n/target$n"
  snapshot "$t" > "$work/before"
  check test "$(install "$t"; echo $?)" = 2
  check contains "$work/out" "error: refusing manifest path $path"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
  check test ! -e "$t/$path"
done
git -C "$kit" checkout -q "$head"

it "a manifest path the clone lacks is refused before anything is written"
git -C "$kit" checkout -q -B missing "$head"
printf 'docs/not-in-the-clone.md\n' >> "$kit/kit-manifest.txt"
git -C "$kit" commit -q -am "list a file the clone lacks"
new_target
snapshot "$t" > "$work/before"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "error: docs/not-in-the-clone.md is in the manifest but not in this clone"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
git -C "$kit" checkout -q "$head"

it "a file where the kit needs a directory is refused before anything is written"
new_target
printf 'not a directory\n' > "$t/.agents"
snapshot "$t" > "$work/before"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "/target$n/.agents exists and is not a directory; move it aside"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"

it "a lock that is not a regular file is refused before anything is written"
new_target
mkdir -p "$t/.github/gh-agent-kit.lock"
snapshot "$t" > "$work/before"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "/target$n/.github/gh-agent-kit.lock exists and is not a regular file; move it aside"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"

it "a directory where the kit removes a dropped file is refused before anything is removed"
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
rm -- "$t/.github/ISSUE_TEMPLATE/config.yml"
mkdir -- "$t/.github/ISSUE_TEMPLATE/config.yml"
git -C "$kit" checkout -q "$dropped"
snapshot "$t" > "$work/before"
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "/target$n/.github/ISSUE_TEMPLATE/config.yml (a file the kit dropped) exists and is not a regular file; move it aside"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
git -C "$kit" checkout -q "$head"

it "an unknown option is refused with the usage, even when a directory has its name"
mkdir -p "$work/opt/-x"
git -C "$work/opt/-x" init -q -b main
check test "$(cd "$work/opt" && "$kit/install.sh" -x > "$work/out" 2>&1; echo $?)" = 2
check contains "$work/out" "usage:"

it "an install at the target's top prints no note about a subdirectory"
new_target
check install "$t"
check test -z "$(grep -F "note:" "$work/out")"

it "a listed file the clone does not track is refused as uncommitted"
git -C "$kit" checkout -q -B untracked "$head"
git -C "$kit" rm -q --cached -- .github/ISSUE_TEMPLATE/config.yml
git -C "$kit" commit -q -m "stop tracking a kit file"
new_target
check test "$(install "$t"; echo $?)" = 2
check contains "$work/out" "?? .github/ISSUE_TEMPLATE/config.yml"
check test ! -e "$t/.github"
git -C "$kit" checkout -q -f "$head"

echo "$passes passed, $failures failed"
[ "$failures" -eq 0 ]
