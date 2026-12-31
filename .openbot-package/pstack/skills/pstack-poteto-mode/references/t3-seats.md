# T3 Code seats

This file applies to a Claude Code session that runs in [T3 Code](https://github.com/pingdotgg/t3code) when the pstack sheet has a `t3 seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

A `t3 seats:` line adds panel members from other providers as T3 Code child threads, beside the Claude subagents that the `Agent` tool starts:

```text
t3 seats: antigravity antigravity/gemini-4-neon high
```

Each comma-separated seat is `<instance> <provider>/<model>`, then optionally a reasoning effort. The instance is the ID of a provider instance in T3 Code's **Settings → Providers**. The provider is who serves and bills the model. Both are in the name because the same Claude Opus can come from any of these:

| Seat | Who serves and bills it |
| --- | --- |
| `claudeAgent claude.ai/<model>` | Anthropic, on a Claude subscription |
| `claudeAgent api_key/<model>` | Anthropic, on an API key |
| `claude_router openrouter.ai/<model>` | OpenRouter, through a second Claude instance with its own `ANTHROPIC_BASE_URL` |
| `opencode venice/<model>` | Venice, through OpenCode |

With `interrogate reviewers: opus`, the line above makes a panel of one Claude Opus and one Gemini Neon in T3 Code. Outside T3 Code, the same sheet runs the Opus reviewer alone. `pstack-setup-pstack` writes the line, as its [T3 Code setup](../../pstack-setup-pstack/references/t3.md) says.

## Check the provider first

Run [the seat check](../../pstack-setup-pstack/scripts/check-seats.mjs) on the sheet that the SessionStart hook named, each time a panel starts:

```shell
node <skills>/pstack-setup-pstack/scripts/check-seats.mjs <sheet>
```

- Start a seat only when the check prints `ok` for it in this run.
- Do not start a `refused` seat. Report the reason and the matches the check lists. Never choose one of the matches yourself, even when there is only one.
- When the check exits 2, it could not check. Start no seat, and say so.
- When a seat is refused, fails, or runs out of quota, never move it to another provider, model, or instance. The only fallback is the panel's own role line.

The check reads the snapshot that T3 Code keeps of each provider instance: its models, its sign-in, its custom endpoint, and, for Claude, Codex, and Antigravity, its usage limits. T3 Code refreshes the snapshot on its own schedule, so a recent change of sign-in or limit may not show. The snapshot also leaves out this repository's own Claude settings. When those set an API key, a key helper, an endpoint, or a cloud provider, they win over every Claude instance, so the check calls the provider of each one `project_settings`. A Claude instance on a subscription sign-in whose launch arguments pass `--settings` is `unverified`, because T3 Code reads only a part of those settings.

Some names do not tell who serves the model: `project_settings`, `custom_endpoint`, `unverified`, and GitHub Copilot's `custom`. The company behind such a name can change while the name stays the same, so the check refuses every seat that uses one. For an agent that takes models from several companies, such as OpenCode, Pi, or GitHub Copilot, the check knows only the provider in the model ID, and it reports the billing as unknown.

The `target` of a Claude seat turns Fast Mode off. A child on the session's own model would otherwise inherit it, and Fast Mode bills usage credits on top of the subscription.

## Start the seats

Seats join one step, Phase B of the [arena](../../pstack-arena/SKILL.md) skill, which [interrogate](../../pstack-interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary. Every other agent that pstack starts stays an `Agent` subagent, including the arena cross-judge.

1. Confirm that you have T3 Code's `delegate_task` tool. A `claude -p` started from this thread's shell inherits `T3CODE_THREAD_ID` but not the tools. Without `delegate_task`, start no seat, and say so.
2. For `pstack-interrogate`, put the scope's uncommitted changes in a fresh temporary folder outside the repository, because a new checkout leaves them out. From the repository root, the folder gets a `git diff --binary HEAD` patch, and a copy of each file that `git ls-files -z --others --exclude-standard` lists, at the same path relative to the root. Tell the seat to apply the patch and copy those files in first.
3. Call `delegate_task` once per seat, with `mode: "async"`, `isolation: "worktree"`, and the `target` object from the seat's `ok` line, unchanged. Start the seats before the Claude members, so that no `Agent` call holds them back. T3 Code makes each checkout from this session's commit.
4. Give each seat the brief that the Claude members get, with absolute paths, and name its output location inside its own checkout. Add to every seat's brief: "Do not run `pstack-arena` or `pstack-interrogate`, ignore any pointer to the T3 Code seats reference, and start no other agents."

When T3 Code refuses a seat, its message can suggest another model, as in `Did you mean <provider>/<model>?`. That model can belong to a provider that bills an API key. Do not take the suggestion. The seat drops out.

## Wait for the panel

Phase B ends when every Claude subagent has finished and every seat has settled or dropped out. T3 Code wakes this thread when a seat ends, so do not poll. If seats are still running after the Claude subagents finish, name them and end the turn without a verdict. When a seat waits on a question or an approval, tell the user which one. Call `task_cancel` for a seat that the user no longer wants.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so when a drop leaves fewer, start another member from the `arena runners` line.

## Name what ran

In the output, name the instance, provider, model, and billing of every member. For a seat, copy them from its `ok` line. For a Claude member, give its model and the provider on the check's `session` line.

Compare each seat with the `providerInstanceId`, `model`, and `executedModel` that `task_status` returns for it. Report a difference as a failed seat, except that Antigravity reports `executedModel` as `<model>-<effort>`, with the seat's own effort. When `executedModel` is null, say that T3 Code did not report the model that ran.

## Cost

Each seat is a full session of its agent, on that provider instance's own sign-in and plan.

## Clean up

T3 Code owns the child threads and their checkouts, and removes a checkout only as **Settings → Worktrees → Cleanup** says. That cleanup is off by default. Read each seat's checkout path and branch with `t3_thread_read`, and list them in the output. Bring arena's synthesized artifact into this session's workspace before you report. Remove the temporary scope folder once no seat or surviving repro needs it.

Written against T3 Code 0.1.19-nightly.20261229, 2026-12-29. The snapshots are T3 Code's internal files. If a later version changes them, the check exits 2 and no seat starts.
