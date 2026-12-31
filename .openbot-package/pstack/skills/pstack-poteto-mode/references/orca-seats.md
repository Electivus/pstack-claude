# Orca seats

This file applies to a Claude Code session that runs in [Orca](https://github.com/stablyai/orca), in one of its terminals or its chat panel, when the pstack sheet has an `orca seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

An `orca seats:` line adds panel members that run in other harnesses as Orca workers, beside the Claude subagents that the `Agent` tool starts:

```text
orca seats: antigravity antigravity/gemini-4-neon high
```

Each comma-separated seat is `<agent> <provider>/<model>`, then optionally a reasoning effort. The agent is an Orca agent ID. The provider is who serves the model, because several providers can offer the same one. With `interrogate reviewers: opus`, the line above makes a panel of one Claude Opus and one Gemini Neon in Orca. Outside Orca, the same sheet runs the Opus reviewer alone. `pstack-setup-pstack` writes the line, as its [Orca setup](../../pstack-setup-pstack/references/orca.md) says.

## Check the provider first

Run [the seat check](../../pstack-setup-pstack/scripts/check-seats.mjs) on the sheet that the SessionStart hook named, each time a panel starts:

```shell
node <skills>/pstack-setup-pstack/scripts/check-seats.mjs <sheet>
```

- Start a seat only when the check prints `ok` for it in this run, and with exactly the `--agent`, `--model`, and `--effort` it prints.
- Do not start a `refused` seat. Report the reason and the matches the check lists. Never choose one of the matches yourself, even when there is only one.
- When the check exits 2, it could not check. Start no seat, and say so.
- When a seat is refused, fails, or runs out of quota, never move it to another provider, model, or agent. The only fallback is the panel's own role line.

The check compares the seat with the models Orca lists and with the sign-in that the agent's own CLI reports. It reads that from this session's environment, and Orca starts the worker from its own. So it cannot see an account, a variable, or a setting that only the worker gets. For agents other than `claude` and `antigravity` it knows only the provider in the model ID, or the agent's own name when the ID has none, and it reports the billing as unknown. Orca takes a model for `opencode` only in an existing workspace, so an `opencode` seat fails to start in the new one it gets here.

## Every other worker start

In a session with an `orca seats:` or `orca workers:` line, pstack also checks each start that goes through the Orca CLI, for a panel or not. A start that a plan covers, or that either line names exactly, runs as usual. Any other prints `provider_unconfirmed` and starts nothing. `orca workers:` takes the same entries as `orca seats:` and adds nobody to a panel.

When a start is refused, tell the user the reason and the starts it lists. Do not run one of them, edit the sheet, or start the agent another way unless the user says so.

## Where seats run

Seats join one step, Phase B of the [arena](../../pstack-arena/SKILL.md) skill, which [interrogate](../../pstack-interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary, beside the members from the `arena runners` or `interrogate reviewers` line. Every other agent that pstack starts stays an `Agent` subagent, including the arena cross-judge, the `pstack-thermos` reviewers, `pstack-swarm` workers, and `poteto-agent` delegates.

## Starting seats

1. Before the first seat, load Orca's own `orchestration` skill and follow it to resolve the Orca CLI and print its version-matched guide with `skills get orchestration`. Take Orca commands from that guide and the installed CLI's help. Orca's docs mark orchestration as experimental, turned on under Settings → Experimental.
2. Start the Claude members as the skill says. In the same step, start one Orca worker per seat, all in one new Orca Run, with the flags the seat check printed. Never adopt a Run that an earlier panel started, and leave its workers alone. Orca's guide says to pass `--model` only when the user named one. The sheet's seat is that choice. Record the Run ID and each worker's dispatch ID, workspace ID and absolute path from Orca. Use those paths for reruns, cleanup and the verdict. Never guess a folder name from an agent ID.
3. Give each seat its own new child workspace. This file does not rely on the commit Orca starts it from, so open the seat's brief with `git checkout --detach <sha>`, where `<sha>` is this session's `HEAD`. A checkout leaves out uncommitted changes, so for interrogate, put the scope's uncommitted changes in a fresh temporary folder outside the repository. From the repository root, the folder gets a `git diff --binary HEAD` patch, and a copy of each file that `git ls-files -z --others --exclude-standard` lists, at the same path relative to the root. Tell the seat to apply the patch and copy those files in after the checkout.
4. Give each seat the brief that the Claude members get, with absolute paths, and name its output location inside its own workspace. Add to every seat's brief: "Do not run `pstack-arena` or `pstack-interrogate`, ignore any pointer to the Orca seats reference, and start no Orca workers." That sentence is an instruction, not a block, so stop and drop a seat that Orca shows starting workers of its own. Orca stops a worker's helpers with it. Name any workspace those helpers made in the output.

## Wait for the panel

Phase B ends when every Claude subagent has finished and every seat has settled or dropped out.

- In an interactive session that Orca can wake, follow the guide and end the turn. Handle each wake from Claude Code or Orca.
- In `claude -p` or when unsure, **stay in the turn**. The SessionStart hook says when the session is `claude -p`. There, every ended turn emits a `result` that a caller may read as final, so do not end the turn to wait for Claude subagents either. While seats are pending, use the blocking wait in `orchestration check` for this Run in the foreground, up to 30 seconds at a time. Get the flags from the installed CLI's help. Run it yourself because it marks messages handled. Act on every delivery, including questions and escalations. Between waits check subagent completions and the deadline. If the wait is unavailable, report the Run ID and pending seats and tell the user to resume this session. Withhold the verdict.

Once the Claude subagents finish, give all unsettled seats one shared 10-minute deadline. Set a background timer if ending the turn, or cap each foreground wait at the time left. At a permission prompt, deny it once with a reason through Orca. At a second prompt or the deadline, check the worker's status and drop it if still unsettled. Follow Orca's stop rules and report any worker whose exit you cannot confirm.

Read each seat's output files at its workspace path, and its transcript with the guide's read command. Its `worker_done` message is only a summary. Arena reads every candidate end to end, and interrogate reruns each finding's command.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so when a drop leaves fewer, start another member from the `arena runners` line.

## Name what ran

In the output, name the agent, provider, model, and billing of every member. For a seat, copy them from its `ok` line. For a Claude member, give its model and the provider on the check's `session` line. Those are the configured values. When Orca's record of the worker also names the model that ran, compare the two, and report a difference as a failed seat.

## Cost

Each seat is a full session of its harness, on that harness's own sign-in and plan.

## Clean up

Clean up **before** reporting the verdict, after arena's last Phase F pass or interrogate's reruns. First bring arena's synthesized artifact into this session's workspace. For interrogate, keep the workspaces needed to run the commands in the verdict. When two reviewers prove the same bug, credit both and keep one working repro.

Only clean up paths this panel created. Remove the temporary scope folder once no worker or surviving repro needs it. For unused seats, follow Orca's worker teardown guide, then use the `orca-cli` worktree removal by recorded workspace ID. Never run `git worktree remove` on an Orca workspace. Remove unused Claude worktrees through the tool that created them. Never force removal or discard edits. If ownership or liveness is uncertain, or removal is refused, leave the workspace. List every retained path and why it remains, including the branch for a refused removal.

Written against the documentation of Orca 1.4.304, 2026-12-10. The seat check was run on Orca 1.4.326, 2026-12-29.
