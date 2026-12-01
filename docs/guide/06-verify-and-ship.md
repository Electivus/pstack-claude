# Verify the result and open a PR

"It compiles" is not evidence. The [Prove It Works principle](../../plugins/pstack/skills/principle-prove-it-works/SKILL.md) makes the agent check the real artifact before it reports success, and your job is to make "the real artifact" checkable. This page covers stating a finish condition, vetting a measured number, generating a verification skill for your app, formally verifying a property tests rarely reach, opening the PR, driving it to merge-ready, and landing it.

Verification is the slowest step in most agent work, because it's the step that usually waits on a human. Make the agent able to do it, and you stop being the bottleneck. Skip it, and running more agents only gets you more unchecked work to review.

## State the finish condition up front

Put what done means in the first prompt, in whatever words fit:

```text
/poteto-mode add json output to this command. text output stays byte-identical, the json parses, both run against the sample project. show me the evidence.
```

Now the agent has three checks it can run, not a mood to satisfy. When the reply comes back, it should carry the exact commands and outputs. If a check couldn't run, a good reply says "inconclusive". A confident reply without evidence is a warning sign.

Match the check to the change:

- A CLI change runs the real command.
- A UI change walks the changed flow in the running app. When it must match a reference pixel for pixel, the [Visual parity playbook](../../plugins/pstack/skills/poteto-mode/playbooks/visual-parity.md) diffs screenshots against a frozen baseline instead of judging by eye.
- A parser or migration replays a saved input.
- A perf change compares before and after profiles.
- A storage change reads back the written value.

Ask for the proof as an artifact you can inspect yourself: the failing test and then the passing one, before and after screenshots, the trace, the terminal transcript. If the fix already merged, ask for the same check again on main. An artifact beats a plausible explanation, because you can challenge it without replaying the whole run.

For a small diff you don't fully trust, [`/blast-radius`](../../plugins/pstack/skills/blast-radius/SKILL.md) finds what it could break elsewhere. It finds the one fact that makes the change safe and proves that fact by running code, not by arguing for it.

## Vet a measured number with `/benchmark-checklist`

A before-and-after number is the easiest evidence to get wrong by accident. A warm cache, a debug build on one side, or work that never ran inside the timed region can each produce a convincing speedup. Before you report or act on a number, type:

```text
/benchmark-checklist vet the export speedup before it goes in the pr
```

[`/benchmark-checklist`](../../plugins/pstack/skills/benchmark-checklist/SKILL.md) asks seven questions and wants evidence from a run for each:

1. What limits the number, and why isn't it double?
2. Did every side run tuned the way production runs?
3. Does the result break a physical limit, like disk bandwidth or core count?
4. Did anything error or return wrong output?
5. Does it reproduce over alternating runs, with a median and a range?
6. Does it matter end to end, on the path a user waits on?
7. Did the work actually happen inside the timed region?

The verdict comes back as faster, slower, no measurable difference, or inconclusive, with the run count, range, and limiter. It says inconclusive when it can't name the limiter or a side ran untuned. `/poteto-mode` already runs the checklist inside the Perf issue and Hillclimb playbooks, so you type it yourself when you measured something outside them, or when someone else's number looks too good. It's the working form of the [Explain the Number principle](../../plugins/pstack/skills/principle-explain-the-number/SKILL.md).

## Create a project verification skill

The UI bullet above hides a real requirement. The agent needs a scripted way to drive your app. If your project has one, great. If not, run:

```text
/create-verification-skill
```

[`/create-verification-skill`](../../plugins/pstack/skills/create-verification-skill/SKILL.md) interviews the repository, not you. It works out what a user touches, how the app launches locally, what can drive it (an existing harness first, otherwise browser and CDP, a PTY, or plain HTTP), what evidence proves behavior, and whether two instances can run side by side. It asks you only what the code can't answer.

It writes a project skill named `verify` at `.claude/skills/verify/`. In a monorepo, it writes the skill in the package directory the work touches. A project skill named `verify` replaces Claude Code's bundled `/verify`, so every playbook that needs to drive the app calls your project's skill. The skill holds agent-facing instructions with exact Launch, Doctor, Drive, Evidence, and Cleanup sections, a Helpers section for any script it ships, plus a feature map under `features/` that indexes what the app does and what result proves each feature works. The generator ships a [worked feature-map example](../../plugins/pstack/skills/create-verification-skill/references/feature-map-example/) with a README index and one file per feature using the four required H2s. Before handing it over, the generator proves the skill once end to end: launch, doctor check, drive one feature, capture evidence, clean up, then confirm the evidence survived the cleanup. If that proof fails, don't use the output.

When you work in Orca, the skill can drive the app through Orca's own tools. A web app runs in Orca's embedded browser: `orca tab create --url <url>` opens it behind the visible tab, and `orca tab list --json` gives its page id. With that id, `orca snapshot --page <id>` reads the page's accessibility tree, and `orca screenshot --page <id>` captures the evidence. `orca computer` drives a native app window, and `orca emulator` drives an iOS or Android simulator.

From then on, "verify it in the app" is a step any agent can execute, in this repo, with no setup conversation. Name it in the prompt when you want the proof in a specific form:

```text
/poteto-mode build the bulk-archive action. use /verify to verify your changes and show me screenshots as proof.
```

```text
/poteto-mode repro this with /verify. if it repros on main, fix it and show me screenshots as proof.
```

Once the verify skill works, a [`/swarm`](../../plugins/pstack/skills/swarm/SKILL.md) can split a full pass by feature-map entry and aggregate the results. A swarm of verifiers also confirms a perf win over a big enough sample, or fuzzes the app for regressions before a PR ships.

Treat the verification skill as infrastructure, not a one-off. Commit it, so every person and every agent on the team drives the app the same way. Then [build the lever](../../plugins/pstack/skills/principle-build-the-lever/SKILL.md). When agents keep writing throwaway scripts to click through the app, ask for a small control CLI that the skill calls instead. Agents spend fewer tokens, and every run becomes repeatable. A CLI that agents use well has these traits:

- A few composable commands, each doing real work, rather than many thin ones.
- A `--dry-run` option on anything destructive.
- Subcommands that reveal features gradually instead of all at once.
- Error messages that say what to do instead.
- Rich `--help` text.
- Machine-readable output, such as JSON.

While you're there, make the dev setup repeatable too: seeded data, test users, and one command that brings the environment up the same way every time.

## Keep the verification skill honest

Apps change, and feature maps go out of date. Run this at least once a day:

```text
/maintain-verification-skill
```

[`/maintain-verification-skill`](../../plugins/pstack/skills/maintain-verification-skill/SKILL.md) audits the generated skill: one read-only source reader per feature in parallel, then one live pass that drives every mapped feature. It ends in exactly one of three outcomes. `clean` means full coverage and nothing to ship. `changed` means one PR of proven corrections, confined to the verification skill's own directory. `blocked` names the blocker. It never edits product code. If the live pass catches a product regression, it reports the regression instead of hiding it with a doc edit.

So nobody has to remember the daily run, schedule it as an Orca automation. With `--repo`, each run gets a new worktree, and `--setup run` runs the repository's setup hooks in it so the app can launch. Orca hands the prompt to Claude Code unchanged, so a prompt that starts with a skill's name runs that skill. Use the full name, with its `pstack:` prefix, so an unattended run can't pick another skill that shares the bare name:

```sh
orca automations create --name verify-upkeep --trigger daily --time 07:00 --provider claude --setup run --repo <selector> --prompt "/pstack:maintain-verification-skill"
```

`orca automations runs` shows the history of past runs.

## Prove a property with a formal verification skill

A verification skill proves the paths you drive. Some bugs live on paths nobody drives: two retries that overlap, a lock that expires mid-write, a state change that arrives out of order. Tests rarely reach those cases. For code where such a bug is costly, run:

```text
/create-formal-verification-skill
```

[`/create-formal-verification-skill`](../../plugins/pstack/skills/create-formal-verification-skill/SKILL.md) picks the target from the code: a promise the code makes, where a break harms users and tests rarely reach the case that breaks it. It picks the strongest target, not the easiest to verify. Name an area or a bug to start there instead:

```text
/create-formal-verification-skill the job lease and retry logic. a job must never run twice at once.
```

The question picks the tool. Whether events can happen in a bad order suits a model checker over a small model of the design, and TLA+ is the default for that in any language. Whether the code behaves for every input suits a verifier that runs on the code. If no verifier runs on your language, the agent says so and tests the real code with generated inputs, not a hand-written model of the function. A property that must hold at every size can need a proof. The agent tells you which tool it chose and why.

It verifies one property and shows that property failing on a broken variant of the code, because a check you've never seen fail proves nothing. When the current code already breaks the property, you get the counterexample as a short sequence of steps in your code's terms. The property stays as stated, so the finding stays a finding. Product code doesn't change unless you ask.

It writes a project skill named for the area, at `.claude/skills/<area>/SKILL.md`, never `verify`, which belongs to the driver skill. That skill tells the next agent whether a change touches the verified code, how to run the check with one command, and how to tell a real bug from a modeling error. Before handing it over, the generator follows that skill once on a scratch change that breaks the property, and the check must catch it. The handoff says what was verified, with which tool and bounds, what the check found, and what it doesn't cover. A pass covers the model or the bound, not the whole system.

The skill also records which code each check covers and the commit where the check last matched it. Merges and refactors that skip the skill can leave the check passing on a description of code that's gone. After them, run [`/maintain-formal-verification-skill`](../../plugins/pstack/skills/maintain-formal-verification-skill/SKILL.md). It updates the verification from the code, reruns it, shows that each updated check can still fail, and tells you whether each failure is drift in the verification or a bug in the code.

## Show the behavior as a statechart

A counterexample in model terms convinces you. The PM or designer who owns the behavior needs to see it in their terms. Run:

```text
/statechart what the user sees when they edit a note offline
```

[`/statechart`](../../plugins/pstack/skills/statechart/SKILL.md) checks a TLA+ model and draws it as a Mermaid statechart of what the user sees, so the picture and the checked model can't drift apart. The reader's rules ("you never see Synced while you're offline") become invariants, and for each rule that breaks, the report gives the shortest path it found, in the reader's words. It also lists any rule a run left unchecked. Above 500 states, the chart draws only those bug paths, and when no rule breaks there is no chart, just the report. When the model describes code, the agent replays each bug path against the real code before the hand-off, so a modeling error doesn't reach the reader as a bug.

## Open the PR

```text
/poteto-mode open the pr. small ordered commits, evidence in the description.
```

The [Opening a PR playbook](../../plugins/pstack/skills/poteto-mode/playbooks/opening-a-pr.md) works from a worktree off trunk, rebases the work into small landable commits, runs `/deslop` over the diff, and runs each CI job's commands locally before the first push. It writes a one-minute briefing as the body and opens the PR ready for review. Stacked follow-ups beat a growing branch.

## Drive the PR to merge-ready with Babysit

An open PR starts collecting blockers immediately. Checks fail, reviewers comment, trunk moves. Hand that churn to the [Babysit playbook](../../plugins/pstack/skills/poteto-mode/playbooks/babysit.md):

```text
/poteto-mode babysit this pr. get it green.
```

Babysit watches the PR, with a bundled watcher on GitHub, or with the Origin CLI when it resolves the repository. The GitHub watcher needs Bun and GitHub CLI 2.48 or later, signed in with `gh auth login`. Babysit takes blockers in order: conflicts, then review threads, then CI. It never rebases or force-pushes. A conflict or a stale base comes back to you with the branch that needs the rebase. The comment triage is skeptical, because humans and bots file real catches and noise in the same list. A finding about billing, data, auth, or security comes back to you. Any other real finding gets a fix, and noise gets dismissed with the disproof posted on the thread. When all you want is status, ask smaller and Babysit answers without starting the loop:

```text
/poteto-mode check on pr 123. anything outstanding?
```

Babysit stops at merge-ready. It never merges, even with everything green, because merging is a different decision. Outside a `/poteto-mode` run, [`/babysit`](../../plugins/pstack/skills/babysit/SKILL.md) is the standalone entry point for one PR. It follows its own rules, which differ from the playbook's.

## Land the stack with Shipping

Green is not the same as safe. When you're ready to land, say so:

```text
/poteto-mode land the stack.
```

The [Shipping playbook](../../plugins/pstack/skills/poteto-mode/playbooks/shipping.md) verifies each PR independently before it arms anything. One fresh verifier per PR, each in its own worktree, proves the behavior live, and only a verdict from an agent that did not write the code counts. When the `arena cross-judge pool` line of your model sheet names a Codex seat or an Orca seat from another model family than the session's, that verifier runs on the first such seat. Then Shipping lands only the contiguous verified run from the bottom, one PR at a time, and reports the first PR that breaks the chain. A verified PR sitting above an unverified one waits, because merging it would pull the gap in underneath. Each merge must hold the head the verifier checked. On GitHub, Shipping merges with `gh pr merge --match-head-commit <sha>`, where `<sha>` is that head. Shipping uses Origin when its CLI resolves the repository, but lands there only once Origin's CLI proves the same head check, and otherwise stops at merge-ready. When a PR landed, Shipping waits for trunk CI on the last merge commit before it replies, or says that trunk runs no CI on push.

Next: [Run work while you sleep](./07-overnight.md).
