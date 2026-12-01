# Run work while you sleep

This is the payoff for everything before it. An agent you can trust to verify its own work is an agent you can leave alone with a hard task. What makes that safe isn't hope. It's a checkable finish condition, an isolated Orca worktree, and a decision log you audit in the morning.

## Earn the trust before the loop

A loop you don't trust just produces unchecked work faster, and the mess compounds with every iteration. Before you leave one running, check that it has earned it:

- You've done the task once by hand, or watched an agent do it, so you know what good looks like.
- The agent has the tools and signals you'd use yourself: the verification skill, the profiler, the logs.
- Every stage proves its work and can stop the line when the work misses the bar.
- You've read a few transcripts and turned the repeated failures into tools, skills, or checks.

Make the loop autonomous only after all four hold. Until then, run it while you watch.

## The overnight contract

A good handoff has the goal, the finish condition, permissions, and an escape hatch. It doesn't need to be long:

```text
/poteto-mode im going to bed. migrate every caller to the new parser in a fresh worktree off <base>.
done means zero old callers, all parser fixtures pass, old api deleted.
keep a decision log. don't ask me before committing.
/loop until done. if you're truly stuck after a few hours, stop and write up why.
```

Walk through what each line buys you:

- "im going to bed" is a session override. The agent keeps going on reversible work and surfaces irreversible actions, product or preference calls no experiment can settle, and a genuine dead end.
- "done means..." turns the goal into checks every iteration can run.
- "fresh worktree off `<base>`" keeps the run from colliding with anything else you have open.
- "don't ask me before committing" makes explicit what poteto-mode already does, since a local commit is reversible. Irreversible writes, such as a force-push to a shared branch or a deploy, still wait for you.
- `/loop` is Claude Code's built-in `loop` skill, not a pstack skill. The [Autonomous run playbook](../../plugins/pstack/skills/poteto-mode/playbooks/autonomous-run.md) uses it to re-check the finish condition. An event to watch, such as CI or a merge, gets a watcher that wakes the agent, with a long heartbeat as a fallback. Without an event, the agent re-checks on a fixed heartbeat.
- The escape hatch lets it stop at a genuine dead end and write up why, which beats eight hours of creative goal reinterpretation.

You can also give the run its own Orca worktree from the start, so it gets its own checkout, terminal, and agent session. The command creates the worktree, so pass the contract with "in a fresh worktree off `<base>`" replaced by "work in this checkout", and start it with the full name, `/pstack:poteto-mode`. Orca hands the prompt to Claude Code unchanged, and a full name can't run another skill that shares the bare name while nobody watches:

```sh
orca worktree create --name parser-migration --base-branch <base> --agent claude --prompt "/pstack:poteto-mode im going to bed. work in this checkout. migrate every caller to the new parser. done means zero old callers, all parser fixtures pass, old api deleted. keep a decision log. don't ask me before committing. /loop until done. if you're truly stuck after a few hours, stop and write up why."
```

To create it on another machine, pass `--project <name>` and `--host <host>`, with a host that `orca host list` prints. A `/loop` lives as long as its Claude Code session. Work that must start again after the session ends belongs in an Orca automation, which [Let loops start themselves](#let-loops-start-themselves) covers.

Because you'll review this work after stepping away, `/poteto-mode` routes it through [`/figure-it-out`](../../plugins/pstack/skills/figure-it-out/SKILL.md), which designs the run's phases before any code and wires in the decision log.

To stop a run on purpose, tell the agent to pause, or that you're about to go offline, restart Claude Code, or quit Orca. The [Pause safely playbook](../../plugins/pstack/skills/poteto-mode/playbooks/pause-safely.md) finishes or backs out of the current step, commits a work-in-progress checkpoint, and writes a resume note. A fresh chat picks the work up from that note through the [Session pickup playbook](../../plugins/pstack/skills/poteto-mode/playbooks/session-pickup.md). Saying "keep going" never triggers a pause.

## What the loop does all night

```mermaid
flowchart TD
    A[Check the finish condition] --> B[Make the smallest justified change]
    B --> C[Verify against the real artifact]
    C --> D{Progress?}
    D -->|Yes| E[Commit]
    D -->|No| F[Discard]
    E --> G[Log one decision row]
    F --> G
    G --> A
```

One change, one check, one log row, every iteration. Changes that didn't help get discarded, not left to ride. A plateau means pivot, not stop, and the finish condition never quietly relaxes to declare victory.

## The morning audit

[`/show-me-your-work`](../../plugins/pstack/skills/show-me-your-work/SKILL.md) is what makes the run reviewable. Each row records the time, phase, decision, reason, an evidence pointer, and the result, in a TSV at `decisions.tsv` (or `.audit/<task-slug>.tsv` when several runs share a directory). It stays local by default. Commit it when the work is ambitious enough that a reviewer needs the trail to trust the result.

When you're back, ask for the run in review form:

```text
/show-me-your-work catch me up on what you did last night
```

Before the skill hands back its summary, it spawns a reviewer on a model from another family to read the trail and the transcripts. In Claude Code, a Codex seat or an Orca seat from another family in your model sheet gives you that reviewer. The reply ends with an Attention section that names the reviewer's model and lists what deserves your scrutiny. Read that section first, then the log rows it points at. You're auditing decisions, not re-reading the whole night.

For a quick status instead of an audit, run [`/ketchup`](../../plugins/pstack/skills/ketchup/SKILL.md) in the chat that ran the work. It reads only, and tells you in plain words what changed since your last message, with the screenshots and small diagrams the work produced. Then it lists each call waiting on you, such as a merge, an approval, or a choice between options, with its pick, the evidence, and the risk, so you can decide from the reply alone.

## When the night holds a queue, not a task

The contract above drives one task to one finish condition. Some nights hold more, a queue of independent changes or a whole program. Two playbooks and one skill scale the same trust up. Neither playbook merges anything. You make every merge yourself.

[Autopilot-full](../../plugins/pstack/skills/poteto-mode/playbooks/autopilot-full.md) runs a queue of independent PRs to merge-ready. Each PR gets one owner agent in its own worktree that carries it from build to merge-ready, and no owner runs the merge. A swarm of fresh verifiers checks the owner's code-ready head. A later rebase or minor fix gets one fresh verifier, and only new behavior, a redesign, or a large new diff calls the full swarm again. Two fix-forwards per PR is the ceiling, and a PR that still fails after the second comes back to you as blocked. Before the first owner starts, the agent tells you how many owners and verifier lanes the queue needs, and a queue of more than three owners waits for your go on that size, unless your request already named it. In the morning, each PR waits for your merge with its verdict and pinned head:

```text
/poteto-mode full autopilot on this queue. each item is independent. i want them merge-ready by morning.
```

[Autopilot-stack](../../plugins/pstack/skills/poteto-mode/playbooks/autopilot-stack.md) runs the same program but stops each PR once it is verified and green at its current head. You wake up to verified PRs, each with its verdict, and after the handoff nobody pushes without your go. It is also the one that stacks: a PR that builds on another PR is based on that PR's branch. Each PR rebases onto its parent's branch, the root onto trunk, and a new head on a lower PR restacks the ones above it, all before the handoff. Pick it when the changes depend on each other, or when you want your own eyes on verified heads before you land them:

```text
/poteto-mode autopilot these five changes. stack them, don't ship. i'll land them in the morning.
```

A whole program, such as a migration across many packages, has no playbook of its own. `/poteto-mode` routes large or cross-cutting work to [`/figure-it-out`](../../plugins/pstack/skills/figure-it-out/SKILL.md), which designs one rigorous run for it:

```text
/poteto-mode migrate every package to the new store. own it until each one is converted and merged. i'll check in twice a day.
```

## Run many bodies of work in parallel

An Orca orchestration Run gives one coordinator agent a task graph and an inbox. The coordinator doesn't write code. It directs workers. In this example each writer gets its own Orca worktree with `--worktree new-child`, though workers can also share an existing checkout. In the coordinator chat, Claude Code loads Orca's `orchestration` skill. The coordinator creates the Run, adds tasks, and starts a worker for each task that's ready:

```sh
orca orchestration run-create --objective "<goal>"
orca orchestration task-create --spec "<first task>"
orca orchestration task-create --spec "<task that needs it>" --deps '["<first_task_id>"]'
orca orchestration task-list --ready
orca orchestration worker-start --task <ready_task_id> --worktree new-child --name <name> --agent claude
```

The first `task-create` prints the id that goes in the second one's `--deps`, and the second task becomes ready only when the first completes. `task-list --ready` shows which tasks can start now. `orca orchestration gate-create --task <task_id> --question "<question>"` holds a task for a call only you can make. To run a new-child worker on a paired Orca server, add `--on <server>` and `--repo <selector>`, with the repository's exact selector on that server.

Start the coordinator with `/poteto-mode`. It runs the playbook and writes each worker's `--spec`. The spec's first line tells the worker to read [`worker.md`](../../plugins/pstack/skills/poteto-mode/worker.md) before anything else, and the rest names the worker's step and the playbook or skill path that applies. With `worker.md` read first, workers hold to the kickoff's bar, decide reversible calls instead of asking you, and open PRs ready for review.

A few habits help:

- Give each body of work its own Run, such as a feature, a migration, a perf push, or a tech-debt cleanup. Several can run side by side.
- Bring in context from related chats, finished ones included. `orca search "<query>"` searches the user and assistant turns of the agent sessions indexed on one Orca host, without tool output, and `/recall` pulls context from past chats into the current one.
- Give each PR a verification swarm before it merges, and let Autopilot-stack or Autopilot-full carry the queue.
- Ask the coordinator for a plan backed by data, and have it answer open questions with prototypes before it asks you.

One prompt can carry a whole Run, from research through execution:

```text
/poteto-mode refactor this repo so its architecture is more agent friendly. use /correct and /architect on past commits and review comments to find the mistakes agents make most here, but don't change the repo until i approve a plan. use /recall for context from past chats. answer open questions with prototypes instead of asking me. come back with a plan backed by real data. once i approve it, run it with autopilot-stack or autopilot-full, and ask me which.
```

## Let loops start themselves

Every loop above still waits for you to start it. A scheduled automation removes that step. Orca runs it on a preset schedule or a cron expression. With `--repo`, each run gets a new worktree and a fresh agent, and `--setup run` runs the repository's setup hooks in it:

```sh
orca automations create --name nightly-triage --trigger "0 2 * * *" --provider claude --setup run --repo <selector> --precheck "<command>" --prompt "/pstack:poteto-mode triage the new bug reports. reproduce each one before you fix it."
```

`--precheck` skips a run when its command exits non-zero, such as when the queue is empty. With `--workspace <selector>` in place of `--repo <selector> --setup run`, every run uses one existing worktree, and `--reuse-session` sends later runs to the previous automation session while it is still live. `orca automations runs` shows each run and each skip.

Software maintenance splits into stages that suit this well: triage a report, reproduce it, fix it, verify the fix. Two rules keep such a line trustworthy:

- Every stage can stop the line. Triage can decide the report is expected behavior, repro can fail to reproduce it, and the fixer can judge the change too risky. Each of those outcomes is useful, because it keeps bad work from reaching the next stage, where it costs more to undo.
- Every stage hands over evidence. Repro attaches screenshots of the broken state, and the fix attaches before-and-after proof. A human can then check that the agent fixed the right thing before reading a line of code.

A run can also start on an event instead of a schedule, such as a Slack message or a GitHub event. Orca starts event-driven runs only for an Orca bot connected to that service:

```sh
orca automations create --name <name> --bot <name> --on "<source>.<event>" --prompt "<prompt>"
```

`orca automations trigger-options` lists the events a bot can start on.

**Pitfall:** a duration is not a finish condition. "work on this for 4 hours" gives the agent nothing to check, and you'll wake up to four hours of motion instead of a result. Give `/loop` a predicate that can pass or fail.

Next: [Steer with principle names](./08-principles.md).
