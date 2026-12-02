# Orca seats

This file is port-only and applies to Claude Code only. Every runtime's build ships this directory, so other runtimes ignore it.

An Orca seat runs a role as an Orca worker instead of the `Agent` tool. It gives Claude Code a real model from another family, such as Codex, Gemini through the `antigravity` agent, or Grok, and can also run Claude itself. It sits beside the [Codex seat](codex-seat.md), which needs no Orca, and keeps the same dispatch contract.

## Sheet syntax

An Orca seat is a value in the Claude Code override sheet `pstack-models.md`, as a role's value or as one entry of a panel list.

- `orca/<agent>` runs the model that agent is configured for. `<agent>` is an Orca agent id matching `[a-z0-9][a-z0-9-]*`, such as `codex`, `antigravity`, `grok`, `claude`, or `pi`.
- `orca/<agent>/<model>` runs that model. `<model>` matches `[a-z0-9][a-z0-9._/-]*` and reaches Orca untouched. Pi takes `provider/id`, so a slash is legal.
- Optionally, `@<level>` after a space sets the reasoning effort. The level is `low`, `medium`, `high`, `xhigh`, or `max`. Orca refuses a level without a model, so the script exits 2 for `orca/codex @high`.

Examples are `orca/codex/gpt-6.2-sol @medium`, `orca/antigravity/gemini-4-neon`, `orca/grok/<slug> @high`, and `orca/claude/opus`.

`scripts/orca-seat.mjs` owns this syntax. Any other value exits 2 with one line on stderr and runs nothing. An Orca seat is opt-in. No default line names one.

## Families

An Orca seat's family goes by its model, not by Orca. `orca/codex` is the Codex family, the same family as a `codex` seat. `orca/claude/...` is a Claude family and is not a cross-family seat. With no model, the family is the agent's own only for a single-family agent, which is `codex`, `grok`, or `claude`. `antigravity` and `pi` serve several families, so a bare `orca/antigravity` runs whatever model the agent is configured for and does not count as a seat from another family. Name the model to count it.

Wherever [codex-seat.md](codex-seat.md) and the skills say "the first Codex seat" of the `arena cross-judge pool` line, an Orca seat from another family than the parent counts the same way. The rules there for second opinions, independent verifiers, arena, and the Eval playbook hold for it.

## Dispatch

1. Write the kickoff an `Agent` seat would get to a file in the seat's scratch directory. Its first line still names `worker.md`.
2. Run the script with the Bash tool and `run_in_background: true`, in the same message as the other seats. Pass the Bash tool a `timeout` as long as the seat may run. A background command is stopped at its timeout. The script then asks Orca to stop the worker, or to release one Orca already reported failed, and its failure line says when Orca did not confirm that. Inspect that dispatch before starting a replacement.

```shell
node <poteto-mode-dir>/scripts/orca-seat.mjs '<seat>' (--cd <dir> | --new-worktree <name> [--base <ref>] [--setup <skip|inherit>]) --prompt <file> --out <file> [--write]
```

`<poteto-mode-dir>` is this skill's directory. `--out` is the file the seat's final answer lands in. Give exactly one of `--cd`, for a checkout that already exists, and `--new-worktree`, for a new one the script has Orca create; `--base` and `--setup` go only with `--new-worktree`.

3. When the run finishes, read `<out>`. Read `<out>.log` on a failure, or for its `dispatch` line when a skill needs the transcript. The log holds one line per Orca call except a `worker-show` that succeeded, the whole reply of a call that failed, the `dispatch` line, and one line per change in the worker's state, stage, liveness, activity, or wait. The log has a `dispatch` line only when Orca named a dispatch. The script starts the log fresh on each run, so it never has more than one.

`--out`, `<out>.spec`, and `<out>.log` must not be the prompt file. The script compares device and inode, so a symlink, a hard link, or a name that differs only in case on a case-insensitive volume does not get past the check. An `<out>` that already exists must be a regular file. The script removes any earlier `<out>` before the run, so an old answer never passes for this one. It also removes any `<out>.spec` and `<out>.log` before it writes them, so a symlink or FIFO left there is replaced by a regular file and never written through. It writes the prompt and a short trailer to `<out>.spec` and hands that to Orca. The trailer names `<out>` as the answer file and asks for a `worker_done` report.

The script exits 0 and prints `orca seat ok: <out>` when the worker settled as succeeded and `<out>` holds an answer. It releases that worker first, so the finished worker does not keep its terminal or stay listed as an open agent. When Orca does not confirm the release, the seat still passes and stderr gets one warning line, in the form [Idle workers](#idle-workers) shows. It also passes a worker that went idle past the limit and left an answer, as [Idle workers](#idle-workers) describes. A worker that succeeds and leaves `<out>` missing, blank, or not a regular file counts as a failure.

Inside an Orca session, Orca also mails the seat's `worker_done` to the parent chat. That mail repeats the result. The answer is `<out>`. A `question` mail from a seat is answered as Orca's orchestration guide says.

The log's `dispatch` line names the seat's Orca dispatch. Read it after a success too, for the transcript. The release archives the transcript first, so reading it after a success works. The transcript command is `"${ORCA_CLI_COMMAND:-orca}" orchestration worker-read --environment local --dispatch <id> --source transcript`, which runs the CLI the script used. A long transcript comes in pages through the cursor each page returns. Where a skill reads a delegate's transcript, as **show-me-your-work** and the Eval playbook do, read that for an Orca seat.

## Effort

Resolve the level as for an `Agent` seat, then append a space and `@<level>` to the seat argument, but only when the seat names a model. A seat with no model runs at the model and effort the agent is configured for, so pass it bare even when the sheet has a `default effort` line. `agy models` lists each Antigravity model once per level, with the level as a suffix. Drop the suffix and pass `@<level>`, or keep the suffix and pass no level.

## Permissions

The script sets no sandbox. The worker runs with whatever permissions, sandbox, network access, and credentials that agent has under Orca, so read-only is an instruction and not a boundary. By default the spec tells the seat to create or change no file but `<out>`. `--write` drops that sentence. The script has no `--network` or `--add-dir` flag, and an unknown flag exits 2.

A seat that writes code gets `--new-worktree <name>`, with `--base <ref>` to build on a commit the default base lacks. The script passes `--worktree new-child --name <name> --setup <skip|inherit>` to `worker-start`, so Orca creates the checkout nested under the parent's worktree, which is the script's own working directory. The checkout skips the repository's setup unless the parent passes `--setup inherit`. Pass it only for a ref the parent trusts, such as its own branch or the trunk, because setup runs that ref's setup script and install hooks with the agent's permissions and no sandbox. With `--setup inherit` under a `wait-for-setup` startup policy, Orca starts the worker only after setup finishes. Without it, a seat that needs dependencies installs them itself. A checkout made with `orca worktree create` would not wait, because `worker-start` never waits for setup in an existing worktree. The parent reads the new checkout's path from the `orca seat worktree: <path>` line on stdout, before `orca seat ok`, or from the `worktree <path>` line in `<out>.log`. When Orca reports no path, the seat still runs and the log says the path is unknown. A seat that only reads, or works in a checkout that already exists, takes `--cd` instead. A checkout Orca did not create, such as one from `git worktree add`, is hidden in Orca's sidebar, with its worker, when the repository's non-Orca worktree visibility is `hide`. With `--cd`, Orca already knows the worktrees of a registered repository. The script asks Orca for `--cd`, then for the git top level of `--cd`, then for the git top level of its own working directory, and starts the worker in the first one Orca knows. When that is not `--cd` itself, the spec tells the seat to work in `--cd`. When Orca knows none, the seat fails.

Every Orca call passes `--environment local`, so a paired server in the operator's shell never receives a seat.

Orca starts the worker the way the operator's setting for new agent tabs says, as a chat or as a terminal. This is verified as a chat. As a terminal, an agent can stop at a dialog only a person answers, as Grok's trust-this-directory dialog did. The log then shows `waitingOnHuman` as a string of the form `<reason> (via <source>)`. That confirmed wait starts a clock. The value `unknown` means Orca did not look, so it leaves the clock as it is. An absent `waitingOnHuman` means Orca looked and found no wait, and only that clears the clock. The limit fires only on a poll that itself confirms the wait. When such a poll finds the clock has run longer than `ORCA_SEAT_WAIT_MS` (default 120000), the script stops the worker and fails the seat with `worker waited on a person: <the string that poll read>`. The wait clock never fires on an `unknown` poll. The idle rule below is separate and can still end such a worker.

## Idle workers

A chat worker can end its turn without reporting `worker_done`. Orca then leaves the dispatch open, and `worker-show` reads `ready` with `activity: idle` for as long as the worker is left. A working worker reads `activity: working`. A poll that reads `idle` starts an idle clock. A poll that reads `working` clears it. A poll with no `activity`, or with another value, leaves it as it is. The limit fires only on a poll that reads `idle`, once the clock has run longer than `ORCA_SEAT_IDLE_MS` (default 120000). The script then stops the worker.

- When `<out>` is a regular file with a non-blank answer, the seat passes. The log notes `worker went idle without worker_done; answer accepted`, and the script prints `orca seat ok: <out>` and exits 0. When Orca does not confirm the stop, stderr also gets one warning line of the form below.
- Otherwise the seat fails with `worker went idle without reporting and left no answer` and the dispatch.

```text
orca seat warning: worker went idle without worker_done, dispatch <id>, stop not confirmed: <state or error>; inspect it before starting a replacement, log <out>.log
orca seat warning: worker succeeded, dispatch <id>, release not confirmed: <state or error>; inspect it before starting a replacement, log <out>.log
```

A worker that waits on its own background work is not idle. A Claude worker that started a background command and ended its turn read `activity: waiting on its background task` until the command finished, 170 s later, and the seat passed. A seat that asks the parent a question through Orca does go idle while it waits for the answer. Answer it within the limit, or raise `ORCA_SEAT_IDLE_MS` for a seat that may wait longer.

## Failure

A usage error exits 2 and prints one line, `orca-seat: <message>`, before any Orca call. It covers a malformed seat, a level with no model, a missing or unknown flag, an empty flag value, a flag given more than once, both or neither of `--cd` and `--new-worktree`, a `--base` or `--setup` without `--new-worktree`, a `--setup` value other than `skip` or `inherit`, a prompt file that is missing, a `--cd` that is not a directory, an `--out` whose directory is missing or that exists and is not a regular file, and a `--prompt` that is `--out`, `<out>.spec`, or `<out>.log`. Fix the call instead of retrying it.

Any other non-zero exit is a dispatch failure. Exit 127 prints `orca seat unavailable: <reason>` when the Orca CLI is not found or `orca agent installed` does not list the agent. Handle it as you handle a slug the `Agent` tool rejects, with the calling skill's own fallback, and report it.

Every remaining failure prints one line to stderr. It exits 1, or 130 for SIGINT and 143 for SIGTERM. The line takes one of these forms.

```text
orca seat failed: <reason>, log <out>.log
orca seat failed: <reason>, dispatch <id>, log <out>.log
orca seat failed: <reason>, dispatch <id> left for inspection, log <out>.log
orca seat failed: <reason>, dispatch <id>, stop not confirmed: <state or error>; inspect it before starting a replacement, log <out>.log
orca seat failed: <reason>, dispatch <id>, release not confirmed: <state or error>; inspect it before starting a replacement, log <out>.log
```

The first form means Orca named no dispatch. Every failure after Orca names one carries the dispatch and says what the script did with it. A bare dispatch means the script stopped or released the worker and Orca confirmed it. A stop is confirmed when `worker-stop` succeeds and reports the dispatch as `stopped`, or as `succeeded` when it had already finished. A stop still in progress reads `stopping` and is not confirmed. Orca answers a stop of a dispatch that had already failed with that state and changes nothing, and the failed worker's terminal may still be open. A release is confirmed when `worker-release` reports `released` or `already_released`. Orca also exits 0 for `retained` and `release_pending`, and the script reports those as not confirmed.

The script never retries `worker-start`. It polls `worker-show` while the worker's state is `starting`, `ready`, or `stopping`. `succeeded` passes when `<out>` holds an answer, and releases the worker. Each other ending does one thing to the worker.

- A start that Orca confirms as `failed`, as it does for an unknown model, is released.
- A start that fails in any other state, such as `outcome_unknown`, is left for inspection.
- A worker polled as `failed` is released, and the reason carries Orca's `lastError`. Orca can acknowledge a start and report it failed later with its terminal still open.
- A worker polled as `stopped` or `abandoned`, or in a state the script does not know, is left for inspection.
- A worker still `ready` whose liveness reads `exited` has lost its process. Orca keeps its dispatch open for recovery, so the seat fails and leaves it for inspection.
- A `worker-start` that times out after Orca accepted it names its dispatch in the error. The seat reports and logs that dispatch like any other.
- A worker polled as `stop_unknown` or `start_unknown` is left for inspection. Someone else's stop or start is unresolved, and more polls do not resolve it.
- A worker that succeeds with no answer is left for inspection.
- A worker that succeeds with an answer is released. The seat passes whether or not Orca confirms the release, and warns when it does not.
- Three failed `worker-show` reads in a row stop the worker.
- A confirmed wait on a person past the limit stops the worker.
- A worker idle past the limit is stopped. The seat passes when `<out>` holds an answer and fails otherwise.
- SIGINT and SIGTERM stop the worker when the script knows its dispatch. When the start receipt or the last poll reported the worker `failed`, they release it instead.

When the line says `left for inspection` or `not confirmed`, inspect that dispatch with `"${ORCA_CLI_COMMAND:-orca}" orchestration worker-show --environment local --dispatch <id>` before you start a replacement. The first seat may still be writing.

The script takes the dispatch from any `worker-start` receipt and handles a signal that came during the start before it reads the rest of the receipt. A signal during the start therefore stops the dispatch the receipt names, or releases it when the receipt says `failed`. The script also yields after each `worker-show` before it acts on the reply, so a signal that came during a poll wins over that poll's success and the seat never prints `orca seat ok`. Once the seat has decided to pass, as during the stop of an idle worker whose answer it accepted, a signal is ignored and the seat exits 0. A signal sent to the whole process group, as Ctrl-C in a terminal sends, also reaches the `orca` child. It can kill that child before the child prints its receipt. The script then knows no dispatch, and `"${ORCA_CLI_COMMAND:-orca}" orchestration worker-list --environment local` shows the worker.

Inside an Orca session, Orca mails an `escalation` to the parent chat for a start that failed. Do not retry the start from the mail. Read the seat's failure line first. A bare dispatch means Orca confirmed the release. Otherwise, inspect the dispatch it names.

## Review gates

An Orca seat that did not write the change counts as an independent reviewer for a review gate.

## Verifiers

A verifier runs the change the way a user would. On an Orca seat that changes four things.

- You create the verifier's worktree at the PR head and point `--cd` at it. The seat can write there, so install dependencies and download CI logs into it before dispatch unless the seat can run them.
- Run the seat with `--write`. The script has no `--network` flag. A verifier's commands inherit the worker's network access and credentials, so check that the worker has the network and a signed-in `gh` before relying on either.
- Name the driver skill in the kickoff by its absolute path, since the seat does not load Claude Code skills.
- The seat returns `PASS`, `PASS+NOTES`, or `FAIL` as text. You post it on the PR verbatim, labelled with the seat, and record the head SHA it ran.

The seat runs with whatever credentials its agent has under Orca. Keep the default split. The seat returns its verdict as text, and the parent posts it and lands the change.

When the seat fails to dispatch, run the verifier as an `Agent` subagent that did not write the change, and say so in the reply.

## Requirements

- The Orca app is running, `orca` resolves on PATH or through `ORCA_CLI_COMMAND`, and `"${ORCA_CLI_COMMAND:-orca}" agent installed --environment local` lists the agent.
- Model slugs come from each agent's CLI: `codex debug models`, `agy models`, `grok models`.
- Orca seats are verified on macOS with Orca 1.4.284, from an Orca chat and from a shell with no Orca variables set.
- `worker-start` needs Orca to resolve a coordinator for the caller. Where it cannot, the start fails and the seat reports Orca's reason.
