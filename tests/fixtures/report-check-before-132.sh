# pr-review.yml's "Fail when no review report was posted" script as it was
# before the server wrote the reviewed lines (issue #132), kept so a test
# runs a report the current server posts through the check a target's older
# workflow still runs. Not installed: kit-manifest.txt does not list it.
# --paginate runs the jq filter once per page, so count lines.
# This run's report carries the marker the server appends with
# this run's id and attempt (a re-run keeps the id): a timestamp
# would also match a report an older run of this pull request
# posted in the same second.
reports=$(gh api --paginate "repos/$REPO/issues/$PR/comments" \
  --jq ".[] | select(.user.login == \"github-actions[bot]\" and (.body | contains(\"<!-- pr-review run $GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT -->\")) and (.body | contains(\"## Review R\"))) | .body")
# The server is restored from the base branch; one older than
# this workflow (a kit update under review in a target) writes
# no marker, so the report is then matched by the start time, as
# before the marker. Only then: with a server that does write it,
# a missing marker means this run posted nothing.
if [ -z "$reports" ] && ! grep -q 'GITHUB_RUN_ATTEMPT' /opt/agent-kit/mcp-server.mjs; then
  # Only comments newer than the last one before the review (ids
  # rise; a timestamp has seconds, which a run being cancelled can
  # share), and, with a server that writes the id-only marker,
  # only ones that carry this run's.
  legacy=true
  grep -q 'pr-review run' /opt/agent-kit/mcp-server.mjs && legacy="(.body | contains(\"<!-- pr-review run $GITHUB_RUN_ID -->\"))"
  reports=$(gh api --paginate "repos/$REPO/issues/$PR/comments" \
    --jq ".[] | select(.id > $LAST_COMMENT_ID and .created_at >= \"$STARTED\" and .user.login == \"github-actions[bot]\" and (.body | contains(\"## Review R\")) and $legacy) | .body")
  [ -z "$reports" ] || echo "::warning::the base branch's server predates the run marker; the report is matched by start time and comment id"
fi
if [ -z "$reports" ]; then
  echo "::error::the reviewer posted no report on pull request $PR"
  exit 1
fi
# The server puts a zero-width space after each @ it posts, so a
# mention in the title notifies no one; the base and title values
# are compared without them, on both sides (below).
zwsp=$(printf '\342\200\213')
closes=$(printf '%s\n' "$reports" | grep -cE '^Closes reviewed: (none|([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#[0-9]+(, ([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#[0-9]+)*)$' || true)
bases=$(printf '%s\n' "$reports" | grep -cE '^Base reviewed: [^[:space:]]+ at [0-9a-f]{40}$' || true)
titles=$(printf '%s\n' "$reports" | grep -cE '^Title reviewed: .+$' || true)
heads=$(printf '%s\n' "$reports" | grep -cE '^Head reviewed: [0-9a-f]{40}$' || true)
if [ "$closes" -ne 1 ] || [ "$bases" -ne 1 ] || [ "$titles" -ne 1 ] || [ "$heads" -ne 1 ]; then
  echo "::error::the report must carry exactly one well-formed 'Closes reviewed:', 'Base reviewed:', 'Title reviewed:' and 'Head reviewed:' line (found $closes, $bases, $titles and $heads)"
  exit 1
fi
# The lines must describe this pull request as it is now, not
# whatever the reviewer chose to write.
pr=$(gh api --method GET "repos/$REPO/pulls/$PR")
# The base commit is the one the server diffed against, which it
# compared with the pull request's base before posting: the same
# commit, or one whose merge base with the head is the same, so
# the reviewed diff is the pull request's diff (a base push raises
# no event, so this is where a review of a stale diff is caught).
want_base="$(jq -r .base.ref <<<"$pr") at $(jq -r .base.sha <<<"$pr")"
want_title=$(jq -r .title <<<"$pr"); want_head=$(jq -r .head.sha <<<"$pr")
want_title=${want_title//"$zwsp"/}
base_now=$(jq -r .base.sha <<<"$pr")
got_base_sha=$(printf '%s\n' "$reports" | grep '^Base reviewed:' | sed -E 's/^Base reviewed: [^[:space:]]+ at //')
if [ "$got_base_sha" != "$base_now" ] && [ "$got_base_sha" != "" ]; then
  mb_reviewed=$(gh api --method GET "repos/$REPO/compare/$got_base_sha...$want_head" --jq .merge_base_commit.sha 2>/dev/null || echo none)
  mb_now=$(gh api --method GET "repos/$REPO/compare/$base_now...$want_head" --jq .merge_base_commit.sha 2>/dev/null || echo live)
  if [ "$mb_reviewed" = "$mb_now" ]; then
    want_base="$(jq -r .base.ref <<<"$pr") at $got_base_sha"
  fi
fi
refs() {
  printf '%s' "$1" \
    | grep -oiE "\b(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved):?[[:space:]]+(([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#|https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/issues/)[0-9]+" \
    | sed -E 's#.*https://github\.com/([^/]+/[^/]+)/issues/([0-9]+)$#\1\#\2#; s#.*[[:space:]]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\#[0-9]+)$#\1#; s#.*[[:space:]]\#([0-9]+)$#\#\1#' \
    | sed -E "s#^$repo_re\##\##I" | sort -u || true
}
repo_re=$(printf '%s' "$REPO" | sed 's/[][\\.^$*+?(){}|#]/\\&/g')
want_closes=$(refs "$(jq -r '.body // ""' <<<"$pr")" | tr '\n' ' ')
got_closes=$(printf '%s\n' "$reports" | grep '^Closes reviewed:' | sed 's/^Closes reviewed:[[:space:]]*//' | tr ',' '\n' | tr -d ' ' | grep -v '^none$' | sed -E "s#^$repo_re\##\##I" | sort -u | tr '\n' ' ' || true)
got_base=$(printf '%s\n' "$reports" | grep '^Base reviewed:' | sed 's/^Base reviewed:[[:space:]]*//')
got_title=$(printf '%s\n' "$reports" | grep '^Title reviewed:' | sed 's/^Title reviewed:[[:space:]]*//')
got_base=${got_base//"$zwsp"/}; want_base=${want_base//"$zwsp"/}
got_title=${got_title//"$zwsp"/}
got_head=$(printf '%s\n' "$reports" | grep '^Head reviewed:' | sed 's/^Head reviewed:[[:space:]]*//')
if [ "$got_closes" != "$want_closes" ] || [ "$got_base" != "$want_base" ] || [ "$got_title" != "$want_title" ] || [ "$got_head" != "$want_head" ]; then
  echo "::error::the report's reviewed lines do not describe the pull request: closes [$got_closes] vs [$want_closes], base [$got_base] vs [$want_base], title [$got_title] vs [$want_title], head [$got_head] vs [$want_head]"
  exit 1
fi
