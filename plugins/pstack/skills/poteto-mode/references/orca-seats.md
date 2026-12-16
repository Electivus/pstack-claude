# Orca seats

This file applies to a Claude Code session that runs in [Orca](https://github.com/stablyai/orca), in one of its terminals or its chat panel, when the pstack sheet has an `orca seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

An `orca seats:` line adds Orca workers to a panel:

```text
orca seats: codex, antigravity
```

Each comma-separated seat is an Orca agent ID, then optionally a model ID that Orca lists for that agent, then optionally a reasoning effort, which Orca accepts only after a model. A two-word seat is an agent and a model, never an agent and an effort. A seat without a model runs on the model its agent is configured with. Give a model only to an agent that Orca's guide says takes one in a new workspace. At Orca 1.4.304 `opencode` does not, so give an `opencode` seat its agent ID alone. Use a seat only when it has one to three words, no word starts with `-`, each word holds nothing but letters, digits, `.`, `_`, `/`, `:`, and `-`, and Orca reports its agent as installed. Drop any other seat and say so. The sheet check reads only role lines, so it does not check this line. `setup-pstack` rewrites the whole sheet, so add the line again after you rerun it.

## Where seats run

Seats join one step, Phase B of the [arena](../../arena/SKILL.md) skill, which [interrogate](../../interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary, beside the members from the `arena runners` or `interrogate reviewers` line. Keep the existing role assignments, including [Orca roles](orca-seat.md) such as `orca/codex` and [Codex CLI roles](codex-seat.md). The steps below apply only to the extra seats on the `orca seats:` line.

## Starting seats

1. Before the first seat, load Orca's own `orchestration` skill and follow it to resolve the Orca CLI and print its version-matched guide with `skills get orchestration`. Take Orca commands from that guide and the installed CLI's help. Orca's docs mark orchestration as experimental, turned on under Settings → Experimental.
2. Start the original panel members as the skill says. In the same step, start one Orca worker per extra seat, all in one new Orca Run, with the seat's agent, model, and effort. Never adopt a Run that an earlier panel started, and leave its workers alone. Record the Run ID and each worker's dispatch ID, workspace ID and absolute path from Orca. Use those paths for reruns, cleanup and the verdict. Never guess a folder name from an agent ID.
3. Give each seat its own new child workspace. For arena, open the brief with `git checkout --detach <sha>` using this session's `HEAD`. For interrogate, start with `git checkout --no-recurse-submodules --detach <sha>` using the SHA from [Review scope](#review-scope), then follow the snapshot instructions there.
4. Give each seat the brief that the original panel members get, with absolute paths, and name its output location inside its own workspace. Add to every seat's brief: "Do not run `arena` or `interrogate`, ignore any pointer to the Orca seats reference, and start no Orca workers." That sentence is an instruction, not a block, so stop and drop a seat that Orca shows starting workers of its own. Orca stops a worker's helpers with it. Name any workspace those helpers made in the output.

## Review scope

Use [interrogate's scope](../../interrogate/SKILL.md#frame). Run this Bash script at the repository root before starting the seats. It prints the SHA to check out. A local patch cannot install a submodule's files, so capture stops on a changed gitlink. If capture, checkout or application fails, report reproduction unavailable and do not run tests.

- For a commit or range, set `scope=revision` and `revision` to that commit or the range tip. Send the review target and any path limits in the brief. Do not send local changes.
- For local changes, set `scope=staged` for HEAD to index, `scope=unstaged` for index to working tree, or `scope=worktree` for HEAD to working tree including untracked files. Set `snapshot` to a fresh temporary directory outside the repository. Pass the selected repository-relative paths as separate arguments. Pass `.` only for a repository-wide review.

```bash
set -eu
if [ "$scope" = revision ]; then
  git rev-parse --verify --end-of-options "${revision:?supply the revision}^{commit}"
  exit
fi

: "${1:?supply the paths in scope}" "${snapshot:?supply a snapshot directory}"
sha=$(git rev-parse --verify HEAD)
diff=(git --literal-pathspecs diff --no-ext-diff --no-textconv --no-color --no-renames
      --ignore-submodules=none --ita-invisible-in-index)
patch() {
  local modes
  modes=$("${diff[@]}" --raw "$@")
  if printf '%s\n' "$modes" | grep -E '^:(160000 |[0-7]+ 160000 )' >/dev/null; then
    echo "submodule reproduction unavailable: a patch cannot install a gitlink's files" >&2
    exit 1
  fi
  "${diff[@]}" --binary --src-prefix=a/ --dst-prefix=b/ "$@"
}

: > "$snapshot/untracked.z"
case "$scope" in
  staged) patch --cached "$sha" -- "$@" ;;
  unstaged)
    "${diff[@]}" --name-only -z -- "$@" > "$snapshot/paths.z"
    paths=()
    while IFS= read -r -d '' path; do paths+=("$path"); done < "$snapshot/paths.z"
    if [ "${#paths[@]}" -gt 0 ]; then
      patch --cached "$sha" -- "${paths[@]}" > "$snapshot/index.patch"
      patch -- "${paths[@]}"
    fi
    ;;
  worktree)
    git --literal-pathspecs ls-files -z --others --exclude-standard -- "$@" > "$snapshot/untracked.z"
    patch "$sha" -- "$@"
    ;;
  *) exit 1 ;;
esac > "$snapshot/tracked.patch"
printf '%s\n' "$sha"
```

Give each seat the same `scope` and, for local reviews, the absolute `snapshot` path. Have it run this block in its own workspace after checkout, before testing. Never fetch, initialize or update submodules for a review.

```sh
set -eu
if [ "$scope" = revision ]; then
  modules=$(git submodule status --recursive)
  changes=$(git status --porcelain=v2 --ignore-submodules=none)
  if printf '%s\n' "$modules" | grep '^[^ ]' >/dev/null ||
     printf '%s\n' "$changes" | grep -E '^[12u] .. S' >/dev/null; then
    echo "submodule reproduction unavailable: checkout does not match the revision" >&2
    exit 1
  fi
else
  if [ "$scope" = unstaged ] && [ -s "$snapshot/index.patch" ]; then
    git apply --whitespace=nowarn --index "$snapshot/index.patch"
  fi
  if [ -s "$snapshot/tracked.patch" ]; then
    if [ "$scope" = staged ]; then
      git apply --whitespace=nowarn --index "$snapshot/tracked.patch"
    else
      git apply --whitespace=nowarn "$snapshot/tracked.patch"
    fi
  fi
fi
```

For `unstaged`, the index is context, not a review target. Review only `git diff`, never `git diff HEAD` or `git diff --cached`. For `staged`, review `git diff --cached`. Only for `worktree`, copy the NUL-delimited paths in `untracked.z` into a separate files directory under `snapshot` and have each seat copy them to the same paths. Preserve relative paths and symlinks without following them.

## Wait for the panel

Phase B ends when the original panel members finish and every extra seat has settled or dropped out.

- In an interactive session that Orca can wake, follow the guide and end the turn. Handle each wake from Claude Code or Orca.
- In `claude -p` or when unsure, **stay in the turn**. The SessionStart hook says when the session is `claude -p`. There, every ended turn emits a `result` that a caller may read as final, so do not end the turn to wait for Claude subagents either. While seats are pending, use the blocking wait in `orchestration check` for this Run in the foreground, up to 30 seconds at a time. Get the flags from the installed CLI's help. Run it yourself because it marks messages handled. Act on every delivery, including questions and escalations. Between waits check subagent completions and the deadline. If the wait is unavailable, report the Run ID and pending seats and tell the user to resume this session. Withhold the verdict.

Once the original panel members finish, give all unsettled seats one shared 10-minute deadline. Set a background timer if ending the turn, or cap each foreground wait at the time left. At a permission prompt, deny it once with a reason through Orca. At a second prompt or the deadline, check the worker's status and drop it if still unsettled. Follow Orca's stop rules and report any worker whose exit you cannot confirm.

Read each seat's output files at its workspace path, and its transcript with the guide's read command. Its `worker_done` message is only a summary. Arena reads every candidate end to end, and interrogate reruns each finding's command.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so start another Claude member when a drop leaves fewer.

## Cost

Each seat is a full session of its harness, on that harness's own sign-in and plan.

## Clean up

Clean up **before** reporting the verdict, after arena's last Phase F pass or interrogate's reruns. First bring arena's synthesized artifact into this session's workspace. For interrogate, keep the workspaces needed to run the commands in the verdict. When two reviewers prove the same bug, credit both and keep one working repro.

Only clean up paths this panel created. Remove the temporary scope folder once no worker or surviving repro needs it. For unused seats, follow Orca's worker teardown guide, then use the `orca-cli` worktree removal by recorded workspace ID. Never run `git worktree remove` on an Orca workspace. Remove unused Claude worktrees through the tool that created them. Never force removal or discard edits. If ownership or liveness is uncertain, or removal is refused, leave the workspace. List every retained path and why it remains, including the branch for a refused removal.

Written against the documentation of Orca 1.4.304, 2026-12-10.
