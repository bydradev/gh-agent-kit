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
work=$(cd "$work" && pwd -P)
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
# insert_before <file> <line> <new line>: puts the new line before each
# line equal to the given one (awk, as sed's \n differs between GNU and
# BSD sed).
insert_before() {
  awk -v at="$2" -v add="$3" '$0 == at { print add } { print }' "$1" > "$1.tmp" && mv -f -- "$1.tmp" "$1"
}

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

it "a fresh install records the OpenAI runner and its hosted and local launchers"
check cmp -s "$kit/.github/scripts/openai-runner.mjs" "$t/.github/scripts/openai-runner.mjs"
check contains "$t/.github/gh-agent-kit.lock" '".github/scripts/openai-runner.mjs",'
check node --check "$t/.github/scripts/openai-runner.mjs"
check contains "$t/.github/scripts/security-scan-local.mjs" 'openai-runner.mjs'
for workflow in pr-review security-scan issue-triage; do
  check contains "$t/.github/workflows/$workflow.yml" 'openai-runner.mjs'
  check contains "$t/.github/workflows/$workflow.yml" 'secrets.OPENAI_API_KEY'
done

it "both installed pre-PR commands work when extracted to a trusted directory"
mkdir "$work/launch" "$work/empty-review-cwd"
for entry in codex-review-local.mjs review-local.mjs; do
  file=".github/scripts/$entry"
  check cmp -s "$kit/$file" "$t/$file"
  check contains "$t/.github/gh-agent-kit.lock" "\"$file\","
  cp "$t/$file" "$work/launch/$entry"
  # An extracted command can show help without a repository in the cwd.
  (cd "$work/empty-review-cwd" && node "$work/launch/$entry" --help) > "$work/review-help" 2>&1
  (cd "$t" && node "$file" --help) > "$work/installed-help" 2>&1
  check cmp -s "$work/review-help" "$work/installed-help"
  for word in "$entry" review scan --model --effort --runner codex claude-code opencode; do
    check contains "$work/review-help" "$word"
  done
done

it "a fresh install puts the local security scan where the setup guide names it, runnable with node"
check cmp -s "$kit/.github/scripts/security-scan-local.mjs" "$t/.github/scripts/security-scan-local.mjs"
check test "$(mode_of "$t/.github/scripts/security-scan-local.mjs")" = 644
check contains "$t/.github/gh-agent-kit.lock" '".github/scripts/security-scan-local.mjs",'
check contains "$kit/docs/setup.md" 'gh api --method GET "repos/OWNER/REPO/contents/.github/scripts/security-scan-local.mjs" \'
check contains "$kit/docs/setup.md" "-f 'ref=main' --jq .content | base64 -d > \"\$scan\" &&"
check contains "$kit/docs/setup.md" 'test -s "$scan" &&'
check contains "$kit/docs/setup.md" 'node "$scan" --pr 42 --head HEAD_SHA'
check contains "$kit/docs/setup.md" 'test -s "$scan" && node "$scan" post --result'
check contains "$kit/docs/setup.md" 'command -v gh base64 mktemp node'
check contains "$kit/docs/setup.md" 'base repository (the one the pull request is opened against'
(cd "$t" && node .github/scripts/security-scan-local.mjs --help) > "$work/scan-help" 2>&1
check contains "$work/scan-help" "exits 0 for no findings, 2 for findings and 3 for a scan"
check contains "$work/scan-help" 'OPENAI_API_KEY'
# --help says to launch the default branch's copy, written outside the checkout,
# without the repository's git.
check contains "$work/scan-help" 'gh api --method GET "repos/<owner/repo>/contents/.github/scripts/security-scan-local.mjs" \'
check contains "$work/scan-help" "-f 'ref=<default>' --jq .content | base64 -d > \"\$scan\" &&"
check contains "$work/scan-help" 'test -s "$scan" &&'
check contains "$work/scan-help" 'test -s "$scan" && node "$scan" post --result'
check contains "$work/scan-help" 'command -v gh base64 mktemp'
# An option it does not take is a scan that did not complete: status 3.
check test "$(cd "$t" && node .github/scripts/security-scan-local.mjs --colour red > /dev/null 2>&1; echo $?)" = 3
check "$kit/install.sh" --check "$t" > /dev/null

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
# can show that nothing was written. Race fixtures write expected contents
# and actual contents separately, so omit timestamps from those comparisons.
snapshot() {
  local entry
  (cd "$1" && find . -path ./.git -prune -o -print | LC_ALL=C sort | while IFS= read -r f; do
    if [ "${2:-}" = without-times ]; then
      entry=$(ls -ld -- "$f")
      printf '%s %s\n' "${entry%% *}" "$f"
      if [ -L "$f" ]; then readlink -- "$f"; fi
    else
      ls -ld -- "$f"
    fi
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

review_launcher=.github/scripts/review-local.mjs

it "a fresh install refuses a different repository-owned review launcher before changing anything"
new_target
mkdir -p "$t/.github/scripts"
printf 'Local review command.\n' > "$t/$review_launcher"
snapshot "$t" > "$work/before"
for run in check_mode install; do
  check test "$("$run" "$t"; echo $?)" = 2
  check contains "$work/out" "$review_launcher differs from the kit's copy"
  check contains "$work/out" "move it aside"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

it "an upgrade refuses a different repository-owned review launcher even if the old lock lists it"
new_target
git -C "$kit" checkout -q -b before-review-launcher "$head"
sed -i.bak '/^\.github\/scripts\/review-local\.mjs$/d' "$kit/kit-manifest.txt"
rm -f "$kit/kit-manifest.txt.bak"
git -C "$kit" add kit-manifest.txt
git -C "$kit" rm -q -- "$review_launcher"
git -C "$kit" commit -q -m "omit the review launcher"
check install "$t"
check test ! -e "$t/$review_launcher"
printf 'Local review command.\n' > "$t/$review_launcher"
insert_before "$t/.github/gh-agent-kit.lock" '    ".github/scripts/codex-review-local.mjs",' "    \"$review_launcher\","
check contains "$t/.github/gh-agent-kit.lock" "\"$review_launcher\","
git -C "$kit" checkout -q "$head" -- kit-manifest.txt "$review_launcher"
git -C "$kit" commit -q -m "introduce the review launcher"
snapshot "$t" > "$work/before"
for run in check_mode install; do
  check test "$("$run" "$t"; echo $?)" = 2
  check contains "$work/out" "$review_launcher differs from the kit's copy"
  check contains "$work/out" "move it aside"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

git -C "$kit" checkout -q "$head"

it "a launcher that appears after preflight is kept"
new_target
mkdir -p "$work/racing-bin"
cat > "$work/racing-bin/cp" <<'EOF'
#!/usr/bin/env bash
if [ "$2" = "$RACE_LAUNCHER_SOURCE" ]; then
  printf 'Local review command.\n' > "$RACE_LAUNCHER_TARGET"
fi
exec "$RACE_REAL_CP" "$@"
EOF
chmod +x "$work/racing-bin/cp"
race_real_cp=$(command -v cp)
with_racing_launcher() {
  PATH="$work/racing-bin:$PATH" RACE_REAL_CP="$race_real_cp" \
    RACE_LAUNCHER_SOURCE="$kit/$review_launcher" RACE_LAUNCHER_TARGET="$t/$review_launcher" \
    install "$t"
}
mkdir -p "$t/.github/scripts"
printf 'Local review command.\n' > "$t/$review_launcher"
snapshot "$t" without-times > "$work/expected"
rm -- "$t/$review_launcher"
check test "$(with_racing_launcher; echo $?)" = 2
check contains "$work/out" "could not create $t/$review_launcher without overwriting it"
check contains "$t/$review_launcher" "Local review command."
snapshot "$t" without-times > "$work/after"
check cmp -s "$work/expected" "$work/after"

it "a link failure at a vacant launcher path explains the requirement and preserves its parents"
mkdir "$work/reject-link"
printf '#!/bin/sh\nexit 1\n' > "$work/reject-link/ln"
chmod +x "$work/reject-link/ln"
for parents in none github scripts; do
  new_target
  case "$parents" in
    github) mkdir "$t/.github" ;;
    scripts) mkdir -p "$t/.github/scripts" ;;
  esac
  snapshot "$t" without-times > "$work/before"
  check test "$(PATH="$work/reject-link:$PATH" install "$t"; echo $?)" = 2
  check contains "$work/out" "could not create $t/$review_launcher; installing the review launcher requires hard-link support"
  snapshot "$t" without-times > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

it "an interrupted launcher install removes its staging directory"
new_target
mkdir "$work/interrupt-link"
printf '#!/bin/sh\nkill -TERM "$PPID"\n' > "$work/interrupt-link/ln"
chmod +x "$work/interrupt-link/ln"
mkdir -p "$t/.github/scripts"
snapshot "$t" without-times > "$work/before"
check test "$(PATH="$work/interrupt-link:$PATH" install "$t"; echo $?)" = 143
snapshot "$t" without-times > "$work/after"
check cmp -s "$work/before" "$work/after"

it "an interruption during launcher parent creation removes only the new directory"
new_target
mkdir "$work/interrupt-mkdir" "$t/.github"
cat > "$work/interrupt-mkdir/mkdir" <<'EOF'
#!/usr/bin/env bash
"$RACE_REAL_MKDIR" "$@" || exit $?
if [ "$2" = "$RACE_LAUNCHER_PARENT" ]; then
  kill -TERM "$PPID"
fi
EOF
chmod +x "$work/interrupt-mkdir/mkdir"
race_real_mkdir=$(command -v mkdir)
snapshot "$t" without-times > "$work/before"
check test "$(PATH="$work/interrupt-mkdir:$PATH" RACE_REAL_MKDIR="$race_real_mkdir" \
  RACE_LAUNCHER_PARENT="$t/.github/scripts" install "$t"; echo $?)" = 143
snapshot "$t" without-times > "$work/after"
check cmp -s "$work/before" "$work/after"

it "a byte-identical launcher replaced with a symlink during adoption is refused"
new_target
mkdir -p "$t/.github/scripts" "$work/racing-cmp"
cp "$kit/$review_launcher" "$t/$review_launcher"
cat > "$work/racing-cmp/cmp" <<'EOF'
#!/usr/bin/env bash
"$RACE_REAL_CMP" "$@" || exit $?
if [ "$4" = "$RACE_LAUNCHER_TARGET" ]; then
  if [ -f "$RACE_COMPARE_MARKER" ]; then
    rm -- "$RACE_LAUNCHER_TARGET"
    ln -s -- "$3" "$RACE_LAUNCHER_TARGET"
  else
    : > "$RACE_COMPARE_MARKER"
  fi
fi
EOF
chmod +x "$work/racing-cmp/cmp"
race_real_cmp=$(command -v cmp)
check test "$(PATH="$work/racing-cmp:$PATH" RACE_REAL_CMP="$race_real_cmp" \
  RACE_LAUNCHER_TARGET="$t/$review_launcher" RACE_COMPARE_MARKER="$work/compare-marker" \
  install "$t"; echo $?)" = 2
check contains "$work/out" "$t/$review_launcher is a symlink"
check test -L "$t/$review_launcher"
check test ! -e "$t/.github/gh-agent-kit.lock"

it "a fresh install can adopt an identical review launcher"
new_target
mkdir -p "$t/.github/scripts"
cp "$kit/$review_launcher" "$t/$review_launcher"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "unchanged  $review_launcher"
check install "$t"
check contains "$work/out" "unchanged  $review_launcher"
check contains "$t/.github/gh-agent-kit.lock" "\"$review_launcher\","

while IFS= read -r line; do
  printf '%s\r\n' "$line"
done < "$kit/$review_launcher" > "$work/launcher-crlf"

it "a uniform CRLF review launcher is adopted without rewriting it"
new_target
mkdir -p "$t/.github/scripts"
cp "$work/launcher-crlf" "$t/$review_launcher"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "unchanged  $review_launcher"
check install "$t"
check contains "$work/out" "unchanged  $review_launcher"
check cmp -s "$work/launcher-crlf" "$t/$review_launcher"
check test "$(check_mode "$t"; echo $?)" = 0

it "launcher adoption rejects CRLF edits, embedded CR, mixed endings and a missing final newline"
crlf_without_lf=$(cat "$work/launcher-crlf")
for variant in edited embedded mixed partial-crlf unterminated; do
  new_target
  mkdir -p "$t/.github/scripts"
  case "$variant" in
    edited) { cat "$work/launcher-crlf"; printf '// Edited.\r\n'; } ;;
    embedded) { printf '\r'; cat "$work/launcher-crlf"; } ;;
    mixed) { head -n 1 "$kit/$review_launcher"; tail -n +2 "$work/launcher-crlf"; } ;;
    partial-crlf) printf '%s' "$crlf_without_lf" ;;
    unterminated) printf '%s' "${crlf_without_lf%$'\r'}" ;;
  esac > "$t/$review_launcher"
  snapshot "$t" > "$work/before"
  for run in check_mode install; do
    check test "$("$run" "$t"; echo $?)" = 2
    check contains "$work/out" "$review_launcher differs from the kit's copy"
    snapshot "$t" > "$work/after"
    check cmp -s "$work/before" "$work/after"
  done
done

it "launcher adoption preserves an unterminated final line, including a trailing CR"
for variant in lf crlf bare-cr; do
  case "$variant" in
    lf)
      printf 'first\nlast' > "$kit/$review_launcher"
      printf 'first\r\nlast' > "$work/launcher-alternate"
      rejected=$'first\r\nlast\r\n'
      ;;
    crlf)
      printf 'first\r\nlast' > "$kit/$review_launcher"
      printf 'first\nlast' > "$work/launcher-alternate"
      rejected=$'first\nlast\n'
      ;;
    bare-cr)
      printf 'first\nlast\r' > "$kit/$review_launcher"
      printf 'first\r\nlast\r' > "$work/launcher-alternate"
      rejected=$'first\r\nlast'
      ;;
  esac
  new_target
  mkdir -p "$t/.github/scripts"
  cp "$work/launcher-alternate" "$t/$review_launcher"
  check test "$(KIT_ALLOW_DIRTY=1 check_mode "$t"; echo $?)" = 1
  check contains "$work/out" "unchanged  $review_launcher"
  KIT_ALLOW_DIRTY=1 check install "$t"
  check cmp -s "$work/launcher-alternate" "$t/$review_launcher"

  printf '%s' "$rejected" > "$t/$review_launcher"
  check test "$(KIT_ALLOW_DIRTY=1 check_mode "$t"; echo $?)" = 2
  check contains "$work/out" "$review_launcher differs from the kit's copy"
done
git -C "$kit" checkout -q "$head" -- "$review_launcher"

it "launcher adoption rejects mixed conversions and preserves a CR inside a line"
for variant in ambiguous mixed swapped embedded; do
  new_target
  mkdir -p "$t/.github/scripts"
  case "$variant" in
    ambiguous)
      printf 'first\r\r\nlast\r\n' > "$kit/$review_launcher"
      printf 'first\r\nlast\n' > "$t/$review_launcher"
      ;;
    mixed)
      printf 'first\r\nlast\n' > "$kit/$review_launcher"
      printf 'first\r\r\nlast\r\n' > "$t/$review_launcher"
      ;;
    swapped)
      printf 'first\r\nlast\n' > "$kit/$review_launcher"
      printf 'first\nlast\r\n' > "$t/$review_launcher"
      ;;
    embedded)
      printf 'fi\rrst\r\nlast\r\n' > "$kit/$review_launcher"
      printf 'fi\rrst\nlast\n' > "$t/$review_launcher"
      ;;
  esac
  if [ "$variant" = embedded ]; then
    check test "$(KIT_ALLOW_DIRTY=1 check_mode "$t"; echo $?)" = 1
    check contains "$work/out" "unchanged  $review_launcher"
    cp "$t/$review_launcher" "$work/launcher-alternate"
    KIT_ALLOW_DIRTY=1 check install "$t"
    check cmp -s "$work/launcher-alternate" "$t/$review_launcher"
  else
    snapshot "$t" > "$work/before"
    for run in check_mode install; do
      check test "$(KIT_ALLOW_DIRTY=1 "$run" "$t"; echo $?)" = 2
      check contains "$work/out" "$review_launcher differs from the kit's copy"
      snapshot "$t" > "$work/after"
      check cmp -s "$work/before" "$work/after"
    done
  fi
  cp "$kit/$review_launcher" "$t/$review_launcher"
  check test "$(KIT_ALLOW_DIRTY=1 check_mode "$t"; echo $?)" = 1
  check contains "$work/out" "unchanged  $review_launcher"
done
git -C "$kit" checkout -q "$head" -- "$review_launcher"

it "an edited launcher is refused even when the current kit lock lists it"
new_target
check install "$t"
check contains "$t/.github/gh-agent-kit.lock" "\"$review_launcher\","
printf 'Edited.\n' > "$t/$review_launcher"
snapshot "$t" > "$work/before"
for run in check_mode install; do
  check test "$("$run" "$t"; echo $?)" = 2
  check contains "$work/out" "$review_launcher differs from the kit's copy"
  check contains "$work/out" "move it aside to preserve it before retrying"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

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

it "an engine upgrade leaves the launcher in place even when a writer has it open"
new_target
git -C "$kit" checkout -q -b review-engine-upgrade "$head"
check install "$t"
review_engine=.github/scripts/codex-review-local.mjs
printf '\n// Updated review engine.\n' >> "$kit/$review_engine"
git -C "$kit" commit -q -m "update the review engine" -- "$review_engine"
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "updated    $review_engine"
check contains "$work/out" "unchanged  $review_launcher"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
# A rewrite of the same bytes on the same inode also counts as a change.
check touch -t 200001010000 "$work/launcher-time"
check touch -r "$work/launcher-time" "$t/$review_launcher"
exec 8>> "$t/$review_launcher"
check install "$t"
check test ! "$t/$review_launcher" -nt "$work/launcher-time"
check test ! "$t/$review_launcher" -ot "$work/launcher-time"
check contains "$work/out" "updated    $review_engine"
check cmp -s "$kit/$review_engine" "$t/$review_engine"
check cmp -s "$kit/$review_launcher" "$t/$review_launcher"
printf '\n// Written through the open launcher.\n' >&8
exec 8>&-
check contains "$t/$review_launcher" "// Written through the open launcher."

it "an upgrade refuses to replace the launcher when a later kit revision changes it"
new_target
check install "$t"
printf '\n// Changed review launcher.\n' >> "$kit/$review_launcher"
git -C "$kit" commit -q -m "change the review launcher" -- "$review_launcher"
snapshot "$t" > "$work/before"
for run in check_mode install; do
  check test "$("$run" "$t"; echo $?)" = 2
  check contains "$work/out" "$review_launcher differs from the kit's copy"
  check contains "$work/out" "move it aside to preserve it before retrying"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

it "an upgrade also preserves a differing launcher when kit history is missing"
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
printf 'Edited.\n' > "$t/$review_launcher"
shallow_kit="$work/shallow-review-kit"
git clone -q --depth 1 --branch dropped "file://$kit" "$shallow_kit"
snapshot "$t" > "$work/before"
for run in check_mode install; do
  check test "$(kit="$shallow_kit"; "$run" "$t"; echo $?)" = 2
  check contains "$work/out" "the lock's kit ref $head is not in the history"
  check contains "$work/out" "$review_launcher differs from the kit's copy"
  check contains "$work/out" "move it aside to preserve it before retrying"
  snapshot "$t" > "$work/after"
  check cmp -s "$work/before" "$work/after"
done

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

it "the block and implementation skill route to the installed scan rule, which survives check-only drift detection"
rule=.github/gh-agent-kit/scan-stand-in.md
check contains "$t/.github/gh-agent-kit.lock" "\"$rule\""
check contains "$t/AGENTS.md" "$rule"
check contains "$t/.agents/skills/github-issue-e2e/SKILL.md" "$rule"
check contains "$t/$rule" 'command -v gh base64 mktemp node'
for key in ANTHROPIC_API_KEY OPENCODE_API_KEY OPENAI_API_KEY; do
  check contains "$t/$rule" "$key"
done
check contains "$t/$rule" '.github/scripts/openai-runner.mjs'
check contains "$t/$rule" 'gh api --method GET "repos/OWNER/REPO/contents/.github/scripts/security-scan-local.mjs" \'
check contains "$t/$rule" "-f 'ref=main' --jq .content | base64 -d > \"\$scan\" &&"
check contains "$t/$rule" 'test -s "$scan" &&'
check contains "$t/$rule" 'node "$scan" --pr 42 --head HEAD_SHA'
check contains "$t/$rule" 'test -s "$scan" && node "$scan" post --result RESULT_FILE'
printf 'Edited.\n' > "$t/$rule"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "updated    $rule"
check contains "$t/$rule" 'Edited.'
check install "$t"
check cmp -s "$kit/$rule" "$t/$rule"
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
check contains "$work/out" "usage: $kit/install.sh [--check]"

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

it "a manifest path the clone lacks prints its own error alone"
git -C "$kit" checkout -q missing
new_target
check test "$(install "$t"; echo $?)" = 2
check test "$(grep -c '^error:' "$work/out")" = 1
git -C "$kit" checkout -q "$head"

# A later kit commit that drops a skill, and one that changes no path.
git -C "$kit" checkout -q -B dropskill "$head"
sed -i.bak '/^\.agents\/skills\/github-issue-e2e\/SKILL\.md$/d' "$kit/kit-manifest.txt"
rm -f "$kit/kit-manifest.txt.bak"
git -C "$kit" commit -q -am "drop a skill"
dropskill=$(git -C "$kit" rev-parse HEAD)
git -C "$kit" checkout -q -B samepaths "$head"
echo "A line." >> "$kit/README.md"
git -C "$kit" commit -q -am "change no kit path"
samepaths=$(git -C "$kit" rev-parse HEAD)
git -C "$kit" checkout -q "$head"
skill_link=".claude/skills/github-issue-e2e"

it "an update removes a dropped skill's link, and --check only reports it"
new_target
check install "$t"
check test -L "$t/$skill_link"
git -C "$kit" checkout -q "$dropskill"
snapshot "$t" > "$work/before"
check test "$(check_mode "$t"; echo $?)" = 1
check contains "$work/out" "removed    $skill_link"
snapshot "$t" > "$work/after"
check cmp -s "$work/before" "$work/after"
check install "$t"
check test ! -e "$t/.agents/skills/github-issue-e2e/SKILL.md"
check test ! -L "$t/$skill_link"
check contains "$work/out" "removed    $skill_link"
check test -z "$(grep -F "kept       $skill_link" "$work/out")"
git -C "$kit" checkout -q "$head"

it "with its own forms, an update still removes a dropped skill"
new_target
check install --issue-forms=own "$t"
git -C "$kit" checkout -q "$dropskill"
check install "$t"
check test ! -e "$t/.agents/skills/github-issue-e2e/SKILL.md"
check test ! -L "$t/$skill_link"
git -C "$kit" checkout -q "$head"

it "a dropped skill's name the target uses itself is kept: its own link, a dangling one, a file"
for own in link dangling file none; do
  new_target
  check install "$t"
  rm -- "$t/$skill_link"
  case "$own" in
    link) mkdir -p "$t/elsewhere"; ln -s ../../elsewhere "$t/$skill_link" ;;
    dangling) ln -s ../../nowhere "$t/$skill_link" ;;
    file) echo "ours" > "$t/$skill_link" ;;
  esac
  git -C "$kit" checkout -q "$dropskill"
  check install "$t"
  if [ "$own" = none ]; then
    check test -z "$(grep -F "$skill_link" "$work/out")"
  else
    check contains "$work/out" "kept       $skill_link (not the kit's symlink; left as is)"
    check test -z "$(grep -F "removed    $skill_link" "$work/out")"
    case "$own" in
      link) check test "$(readlink "$t/$skill_link")" = ../../elsewhere ;;
      dangling) check test "$(readlink "$t/$skill_link")" = ../../nowhere ;;
      file) check test "$(cat "$t/$skill_link")" = ours ;;
    esac
  fi
  git -C "$kit" checkout -q "$head"
done

it "a dropped skill's link is not removed through a .claude or .claude/skills symlink"
for at in .claude .claude/skills; do
  new_target
  check install "$t"
  rm -rf -- "$t/.claude"
  mkdir -p "$work/links-$n/skills"
  ln -s ../../.agents/skills/github-issue-e2e "$work/links-$n/skills/github-issue-e2e"
  if [ "$at" = .claude ]; then
    ln -s "$work/links-$n" "$t/.claude"
  else
    mkdir "$t/.claude"
    ln -s "$work/links-$n/skills" "$t/.claude/skills"
  fi
  git -C "$kit" checkout -q "$dropskill"
  check install "$t"
  check test -L "$work/links-$n/skills/github-issue-e2e"
  check test "$(ls -A "$work/links-$n/skills")" = github-issue-e2e
  check contains "$work/out" "kept       .claude/skills (a symlink"
  git -C "$kit" checkout -q "$head"
done

it "a dropped file that is gone, a dangling link or a link to a directory is handled without a refusal"
for state in gone dangling dirlink; do
  new_target
  check install "$t"
  p=.github/ISSUE_TEMPLATE/config.yml
  rm -- "$t/$p"
  case "$state" in
    dangling) ln -s nowhere "$t/$p" ;;
    dirlink) mkdir -p "$t/elsewhere"; ln -s ../../elsewhere "$t/$p" ;;
  esac
  git -C "$kit" checkout -q "$dropped"
  check install "$t"
  check test ! -L "$t/$p"
  check test ! -e "$t/$p"
  if [ "$state" = gone ]; then
    check test -z "$(grep -F "removed    $p" "$work/out")"
  else
    check contains "$work/out" "removed    $p (no longer in the kit)"
  fi
  git -C "$kit" checkout -q "$head"
done

it "a lock whose ref is another branch's commit removes nothing it lists"
git -C "$kit" checkout -q -B side "$head"
printf '.github/workflows/ours.yml\n' >> "$kit/kit-manifest.txt"
mkdir -p "$kit/.github/workflows" && echo "ours: true" > "$kit/.github/workflows/ours.yml"
git -C "$kit" add -A && git -C "$kit" commit -q -m "list one more workflow"
side=$(git -C "$kit" rev-parse HEAD)
git -C "$kit" checkout -q "$head"
new_target
check install "$t"
echo "ours: true" > "$t/.github/workflows/ours.yml"
sed -i.bak "s/\"ref\": \"$head\"/\"ref\": \"$side\"/" "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
insert_before "$t/.github/gh-agent-kit.lock" '    ".github/workflows/pr-review.yml",' '    ".github/workflows/ours.yml",'
check grep -qxF '    ".github/workflows/ours.yml",' "$t/.github/gh-agent-kit.lock"
check install "$t"
check contains "$work/out" "is not in the history of this clone's commit"
check test -f "$t/.github/workflows/ours.yml"

it "a lock whose ref has no manifest removes nothing, and the install goes on"
git -C "$kit" checkout -q -B nomanifest "$head"
git -C "$kit" rm -q -- kit-manifest.txt && git -C "$kit" commit -q -m "no manifest"
nomanifest=$(git -C "$kit" rev-parse HEAD)
git -C "$kit" checkout -q "$head" -- kit-manifest.txt && git -C "$kit" commit -q -m "the manifest again"
again=$(git -C "$kit" rev-parse HEAD)
new_target
git -C "$kit" checkout -q "$head"
check install "$t"
sed -i.bak "s/\"ref\": \"$head\"/\"ref\": \"$nomanifest\"/" "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
git -C "$kit" checkout -q "$again"
check install "$t"
check contains "$work/out" "the lock's kit ref $nomanifest is not in the history"
check contains "$t/.github/gh-agent-kit.lock" "\"ref\": \"$again\","
git -C "$kit" checkout -q "$head"

it "a lock from before the issue forms choice installs the kit's forms"
new_target
check install "$t"
sed -i.bak '/"issue_forms"/d' "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
check install "$t"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "kit",'

it "with its own forms, the target's seed file is still its own"
new_target
mkdir -p "$t/.github"
echo "ours" > "$t/.github/security-review-instructions.md"
check install --issue-forms=own "$t"
check test "$(cat "$t/.github/security-review-instructions.md")" = ours
check contains "$work/out" "kept       .github/security-review-instructions.md (seed file"

it "with its own forms, a form the manifest seeds is no seed in the lock"
git -C "$kit" checkout -q -B seedform "$head"
sed -i.bak 's|^\.github/ISSUE_TEMPLATE/config\.yml$|seed .github/ISSUE_TEMPLATE/config.yml|' "$kit/kit-manifest.txt"
rm -f "$kit/kit-manifest.txt.bak"
git -C "$kit" commit -q -am "seed a form"
new_target
check install --issue-forms=own "$t"
check contains "$t/.github/gh-agent-kit.lock" '"seeds": [".github/security-review-instructions.md"],'
git -C "$kit" checkout -q "$head"

it "the lock is written again when its ref, dirty state, issue forms or paths change"
# A later commit with the same paths.
new_target
check install "$t"
git -C "$kit" checkout -q "$samepaths"
check install "$t"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check contains "$t/.github/gh-agent-kit.lock" "\"ref\": \"$samepaths\","
git -C "$kit" checkout -q "$head"
# Clean to dirty and back, at the same commit.
new_target
check install "$t"
echo "# local" >> "$kit/.github/workflows/pr-review.yml"
check env KIT_ALLOW_DIRTY=1 "$kit/install.sh" "$t" > "$work/out" 2>&1
check contains "$t/.github/gh-agent-kit.lock" '"dirty": true,'
git -C "$kit" checkout -q -- .github/workflows/pr-review.yml
check install "$t"
check contains "$t/.github/gh-agent-kit.lock" '"dirty": false,'
# A manifest without forms: the choice alone changes.
git -C "$kit" checkout -q -B noforms "$head"
sed -i.bak '/^\.github\/ISSUE_TEMPLATE\//d' "$kit/kit-manifest.txt"
rm -f "$kit/kit-manifest.txt.bak"
git -C "$kit" commit -q -am "no forms"
new_target
check install "$t"
check install --issue-forms=own "$t"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check contains "$t/.github/gh-agent-kit.lock" '"issue_forms": "own",'
git -C "$kit" checkout -q "$head"
# A path dropped from the lock by hand.
new_target
check install "$t"
sed -i.bak '/^    "\.github\/scripts\/mcp-server\.mjs",$/d' "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
check install "$t"
check contains "$work/out" "wrote      .github/gh-agent-kit.lock"
check contains "$t/.github/gh-agent-kit.lock" '".github/scripts/mcp-server.mjs",'

it "only the kit's skills are linked into .claude/skills"
new_target
check install "$t"
check test "$(ls -A "$t/.claude/skills" | LC_ALL=C sort)" = "$(manifest_paths | sed -n 's|^\.agents/skills/\([^/]*\)/SKILL\.md$|\1|p' | LC_ALL=C sort)"

it "a lock path outside the target is never removed, even when its ref's manifest listed it"
# An ancestor kit commit whose manifest lists ../outside.txt, and the
# lock edited to name it: the update must not reach out of the target.
git -C "$kit" checkout -q -B outside "$head"
printf '../outside.txt\n' >> "$kit/kit-manifest.txt"
git -C "$kit" commit -q -am "list a path outside the target"
outside_ref=$(git -C "$kit" rev-parse HEAD)
git -C "$kit" checkout -q "$head" -- kit-manifest.txt
git -C "$kit" commit -q -m "drop it again"
new_target
check install "$t"
echo "keep me" > "$work/outside.txt"
sed -i.bak "s/\"ref\": \"[0-9a-f]*\"/\"ref\": \"$outside_ref\"/" "$t/.github/gh-agent-kit.lock"
rm -f "$t/.github/gh-agent-kit.lock.bak"
insert_before "$t/.github/gh-agent-kit.lock" '    ".github/workflows/pr-review.yml",' '    "../outside.txt",'
check contains "$t/.github/gh-agent-kit.lock" "\"ref\": \"$outside_ref\","
check grep -qxF '    "../outside.txt",' "$t/.github/gh-agent-kit.lock"
check install "$t"
check test "$(cat "$work/outside.txt")" = "keep me"
check test -z "$(grep -F "outside.txt" "$work/out")"
git -C "$kit" checkout -q "$head"

it "a second install keeps the kit's links as unchanged and lists no new file"
new_target
check install "$t"
git -C "$t" add -A && git -C "$t" commit -q -m "install the kit"
check install "$t"
check grep -qx "unchanged  .claude/skills/github-pr-review" "$work/out"
check test -z "$(grep -F "kept       .claude/skills/github-pr-review" "$work/out")"
check test -z "$(grep -x "new:" "$work/out")"

it "a file at a skill's link name is kept, and the install goes on"
new_target
mkdir -p "$t/.claude/skills"
echo "ours" > "$t/.claude/skills/github-pr-review"
check install "$t"
check test "$(cat "$t/.claude/skills/github-pr-review")" = ours
check contains "$work/out" "kept       .claude/skills/github-pr-review (not the kit's symlink"
check test -f "$t/.github/gh-agent-kit.lock"

it "a .claude/skills that is a symlink is not linked into"
new_target
mkdir -p "$t/.claude" "$work/skills-elsewhere-$n"
ln -s "$work/skills-elsewhere-$n" "$t/.claude/skills"
check install "$t"
check test -z "$(ls -A "$work/skills-elsewhere-$n")"
check contains "$work/out" "kept       .claude/skills (a symlink"

it "a block doc with a second start marker inside its block is refused"
new_target
git -C "$kit" checkout -q "$head"
insert_before "$kit/docs/agents-md-block.md" '<!-- gh-agent-kit:work-tracking:end -->' '<!-- gh-agent-kit:work-tracking:start -->'
check test "$(grep -cxF '<!-- gh-agent-kit:work-tracking:start -->' "$kit/docs/agents-md-block.md")" = 2
check test "$(KIT_ALLOW_DIRTY=1 "$kit/install.sh" "$t" > "$work/out" 2>&1; echo $?)" = 2
check contains "$work/out" "docs/agents-md-block.md has no single block between its markers"
git -C "$kit" checkout -q -- docs/agents-md-block.md

it "two start markers, two end markers or an end marker alone are skipped"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:start -->\n<!-- gh-agent-kit:work-tracking:start -->\n<!-- gh-agent-kit:work-tracking:end -->' "its markers are not one start followed by one end"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:start -->\n<!-- gh-agent-kit:work-tracking:end -->\n<!-- gh-agent-kit:work-tracking:end -->' "its markers are not one start followed by one end"
skipped "$agents_md"$'\n\n<!-- gh-agent-kit:work-tracking:end -->' "its markers are not one start followed by one end"

it "the block goes before the first of several later headings"
new_target
printf '%s\n\n## Later\n\n## Last\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n' "$agents_md"; kit_block; printf '\n## Later\n\n## Last\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a fence left open after the section's end is no reason to skip"
new_target
printf '%s\n\n## Later\n\n```sh\nnpm test\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n' "$agents_md"; kit_block; printf '\n## Later\n\n```sh\nnpm test\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a fence closes only on a bare line of its own character, and a backtick fence's info has no backtick"
# Inside a backtick fence, a tilde line and a fence line with text after
# it close nothing; a ``` line whose info has a backtick opens nothing (it
# starts the setext heading's paragraph), a ~~~ line whose info has one
# opens a fence.
new_target
body=$'```\n~~~\n## Inside\n``` x\n## Inside too\n```\n\n``` a`b\nLater\n-----\n'
printf '%s\n\n%s' "$agents_md" "$body" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n```\n~~~\n## Inside\n``` x\n## Inside too\n```\n\n' "$agents_md"; kit_block; printf '\n``` a`b\nLater\n-----\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"
new_target
body=$'~~~ a`b\n## Inside\n~~~\n\n## Later\n'
printf '%s\n\n%s' "$agents_md" "$body" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n~~~ a`b\n## Inside\n~~~\n\n' "$agents_md"; kit_block; printf '\n## Later\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

it "a blank line ends a list item, so a setext heading after it ends the section"
new_target
printf '%s\n\n- item\n\nLater\n-----\n' "$agents_md" > "$t/AGENTS.md"
check install "$t"
{ printf '%s\n\n- item\n\n' "$agents_md"; kit_block; printf '\nLater\n-----\n'; } > "$work/expected"
check cmp -s "$work/expected" "$t/AGENTS.md"

# cp stand-in that fails on cp -p (AGENTS.md's copy), so the block write
# fails after the kit files are written.
mkdir -p "$work/cpfail"
real_cp=$(command -v cp)
printf '#!/bin/sh\n[ "$1" = -p ] && { echo "cp: failed" >&2; exit 1; }\nexec "%s" "$@"\n' "$real_cp" > "$work/cpfail/cp"
"$real_chmod" 0755 "$work/cpfail/cp"

it "a failed AGENTS.md write stops the install and leaves no temporary file"
new_target
check test "$(PATH="$work/cpfail:$PATH" "$kit/install.sh" "$t" > "$work/out" 2>&1; echo $?)" = 1
check contains "$work/out" "cp: failed"
check test "$(cat "$t/AGENTS.md")" = "$agents_md"
check test -z "$(temp_files "$t")"

echo "$passes passed, $failures failed"
[ "$failures" -eq 0 ]
