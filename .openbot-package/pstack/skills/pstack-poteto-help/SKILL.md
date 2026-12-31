---
name: pstack-poteto-help
description: Guides users through pstack setup, $pstack-poteto-mode, and picking the skill, playbook, or principle for a task. Type $pstack-poteto-help with a question.
---

# Poteto help

On OpenBot, read the [OpenBot mapping](../pstack-poteto-mode/references/openbot-tools.md), including its per-skill notes, before following this skill, unless you already read it in this chat.

Answer the user's question about pstack, hand them a prompt they can send, and link the file the answer came from. For a help question, don't start the work. The user asked how, and a pstack run spends real tokens, so let them send the prompt.

A message that asks for work, such as "use pstack to fix this bug", is not a help question. Read [`pstack-poteto-mode`](../pstack-poteto-mode/SKILL.md) and do the work under it.

This file maps questions to the installed skills, playbooks, and platform mappings that own the answers. Read the matching source before answering. Its instructions take precedence over this map and any upstream guide, which describes Cursor and may differ from this port. The local links point to skills installed beside this one, so give the user the file's public copy: `https://github.com/Electivus/pstack-claude/blob/main/.openbot-package/pstack/skills/` followed by the skill's folder and the file's path in it, as in `pstack-how/SKILL.md`.

## Find out what they need

Infer the need from the message and the conversation. A named situation, such as "which skill reviews a PR?", goes straight to its section. If the need is still unclear, ask one multiple-choice question with these options, then answer only the section they pick:

- Get set up
- Start a task with `$pstack-poteto-mode`
- Pick a skill for a situation
- Fix a run that went wrong
- Make pstack my own

Check the state that changes the answer, and mention it only when it does:

- For model or routing questions, identify the runtime and installation type, then read [`pstack-setup-pstack`](../pstack-setup-pstack/references/runtimes.md) for the sheet's location and how that runtime loads it. Check that configuration before saying whether defaults or overrides apply.
- No project `verify` or `verify-*` skill or other app harness means agents have no scripted way to drive the app. Mention `$pstack-create-verification-skill` when the question is about proving a change works.
- No formal verification skill in the project means no property is checked past what tests reach. Mention `$pstack-create-formal-verification-skill` when the question is about a race, an invariant, or another case tests rarely hit. When one exists and the code it covers changed after the commit it records as last in sync, mention `$pstack-maintain-formal-verification-skill` if the question touches that code.

When the model sheet is missing and it matters, ask whether the user wants to pick a model for each role and a default effort now. It matters when the user is new, the question is about setup or cost, or the answer depends on which models run. Ask at most once per chat. If the need is also unclear, ask both questions together. Offer two choices:

- Now: give them `$pstack-setup-pstack` to type, and answer their question too.
- Later: answer their question, and add one line saying every role keeps its default model until they run `$pstack-setup-pstack`.

## Get set up

1. Identify the user's runtime and whether they want a native plugin/package or skills-only installation. Read its section in the [README](https://github.com/Electivus/pstack-claude/blob/main/README.md#install) or [shared installation reference](https://github.com/Electivus/pstack-claude/blob/main/docs/reference.md#shared-skills-installation), then give the matching install command.
2. Read [`$pstack-setup-pstack`](../pstack-setup-pstack/SKILL.md), including its [Other runtimes](../pstack-setup-pstack/references/runtimes.md) table, before explaining model choices, effort, sheet loading, or automatic routing. For a bundled routing hook or extension, use its persistent `session hook: off` setting in the current runtime's sheet to turn routing off. In a Claude Code cloud session, where the sheet does not persist, set `PSTACK_SESSION_HOOK=off` in the cloud environment instead. After the model sheet, it offers once each to generate a verification skill and a formal verification skill for the project, unless the project already has one.
3. Offer a first task prompt with a goal and a check that can pass or fail, per [`references/prompting.md`](references/prompting.md). Use the current runtime's invocation syntax from the [slash-command reference](https://github.com/Electivus/pstack-claude/blob/main/docs/reference.md#slash-commands).

Before giving runtime-specific instructions or adapting a recipe, read the [Codex mapping](../pstack-poteto-mode/references/codex-tools.md) or [Pi mapping](../pstack-poteto-mode/references/pi-tools.md) when applicable. Their routing sections cover hook trust, extension loading, and skills-only installs. For other runtimes, use the [runtime support reference](https://github.com/Electivus/pstack-claude/blob/main/docs/reference.md#runtime-support).

If cost is the worry, say where the tokens go and how to spend fewer. pstack spends extra tokens on subagents and review panels. Rerun `$pstack-setup-pstack` and pick a lower effort or cheaper models. A role set to `auto` or `inherit-parent` runs on the chat's model, which costs less when the chat runs on a cheaper model. A shorter panel list runs fewer subagents, one for each entry. Save `$pstack-poteto-mode` for work that needs rigor.

## Start a task with `$pstack-poteto-mode`

`$pstack-poteto-mode` matches the task to a playbook, copies the playbook's steps into the todo list, and runs the other skills as the steps need them. A good prompt states the goal and how to tell it's done. It doesn't list skills, because a hand-written sequence tends to drop or reorder steps the playbook would keep. Read [`references/prompting.md`](references/prompting.md) before you help word one.

For whether later tasks route automatically, use the setup and runtime sources under [Get set up](#get-set-up). Check that routing is enabled for this installation before promising it. Without automatic routing, invoke `pstack-poteto-mode` for each new task. Mid-chat, "new task" makes the mode match a fresh playbook. For subagent defaults, read [pstack-poteto-mode's Subagents section](../pstack-poteto-mode/SKILL.md#subagents) and the current runtime's mapping.

## Pick a skill

The default answer is `$pstack-poteto-mode`, which runs most of the others when its steps need them. Name a skill directly when the user wants more or less of something than the playbook gives. Read the skill before you recommend it, and give one example prompt.

| The user wants to | Skill |
|---|---|
| Do any non-trivial task with rigor | [`$pstack-poteto-mode`](../pstack-poteto-mode/SKILL.md) |
| Check that the agent understood their goal and the problem before it starts | [`$pstack-in-your-own-words`](../pstack-in-your-own-words/SKILL.md) |
| Get a prompt rewritten deeper, not bigger, before sending it: what a top professional would add, their raw material and methods, and an outside check. It returns the prompt and doesn't do the task | [`$pstack-sharpen`](../pstack-sharpen/SKILL.md) |
| Learn the expert words for what they're building, including words borrowed from neighboring fields, with every cited source checked, and get their description rewritten with them | [`$pstack-reframe`](../pstack-reframe/SKILL.md) |
| Know how code works now, or where new code should live | [`$pstack-how`](../pstack-how/SKILL.md) |
| Know why code is shaped this way, or where a number came from | [`$pstack-why`](../pstack-why/SKILL.md) |
| Understand a change or subsystem, explained plainly | [`$pstack-teach`](../pstack-teach/SKILL.md) |
| Catch up on their own recent work on a topic | [`$pstack-recall`](../pstack-recall/SKILL.md) |
| Catch up on what changed in this chat since their last message, in plain words and small visuals, with every item waiting on them listed and decidable from the reply alone | [`$pstack-ketchup`](../pstack-ketchup/SKILL.md) |
| Catch up like `$pstack-ketchup`, in a short subtitled video of slides, with the waiting calls as text under it | [`$pstack-ketchup-video`](../pstack-ketchup-video/SKILL.md) |
| Know what a small diff could break outside itself | [`$pstack-blast-radius`](../pstack-blast-radius/SKILL.md) |
| Settle types and module shape before code that crosses a function boundary | [`$pstack-architect`](../pstack-architect/SKILL.md) |
| Get several attempts at one brief, merged into the best one | [`$pstack-arena`](../pstack-arena/SKILL.md) |
| Run parallel checks over slices, or race workers | [`$pstack-swarm`](../pstack-swarm/SKILL.md) |
| Have different models review a diff and try to break it | [`$pstack-interrogate`](../pstack-interrogate/SKILL.md) |
| Fix a bug test-first when a cheap local test exists | [`$pstack-tdd`](../pstack-tdd/SKILL.md) |
| Apply TypeScript rules to `.ts` or `.tsx` work | [`$pstack-typescript-best-practices`](../pstack-typescript-best-practices/SKILL.md) |
| Strip comments before review, using a reviewer that didn't write them | [`$pstack-no-comments`](../pstack-no-comments/SKILL.md) |
| Clean AI tells out of prose | [`$pstack-unslop`](../pstack-unslop/SKILL.md) |
| Write docs, an RFC, a README, a PR description, or a commit message to a standard | [`$pstack-technical-writing`](../pstack-technical-writing/SKILL.md) |
| Hear the last reply again in plain words | [`$pstack-bro`](../pstack-bro/SKILL.md) |
| Give agents a scripted way to drive the app and prove behavior | [`$pstack-create-verification-skill`](../pstack-create-verification-skill/SKILL.md) |
| Bring a verification skill and its feature map back in line with the app | [`$pstack-maintain-verification-skill`](../pstack-maintain-verification-skill/SKILL.md) |
| Formally verify a race, invariant, or other property that tests rarely reach | [`$pstack-create-formal-verification-skill`](../pstack-create-formal-verification-skill/SKILL.md) |
| Bring a formal verification back in line after the code it covers changed, and learn whether a failure is drift or a bug | [`$pstack-maintain-formal-verification-skill`](../pstack-maintain-formal-verification-skill/SKILL.md) |
| Show a TLA+ model or a Lean 4 proof as Mermaid charts, with the shortest path to each rule break or unproven gap | [`$pstack-statechart`](../pstack-statechart/SKILL.md) |
| Vet a performance number before reporting or acting on it | [`$pstack-benchmark-checklist`](../pstack-benchmark-checklist/SKILL.md) |
| Run a large or cross-cutting change, or one to review after stepping away | [`$pstack-figure-it-out`](../pstack-figure-it-out/SKILL.md) |
| Keep a decision log during a run, and review it afterward | [`$pstack-show-me-your-work`](../pstack-show-me-your-work/SKILL.md) |
| Pick a model for each role and a default effort | [`$pstack-setup-pstack`](../pstack-setup-pstack/SKILL.md) |
| Turn their own working habits into a personal mode skill | [`$pstack-automate-me`](../pstack-automate-me/SKILL.md) |
| Turn what a finished task taught into skill edits | [`$pstack-reflect`](../pstack-reflect/SKILL.md) |
| Stop agents from repeating the same mistakes in this repo | [`$pstack-correct`](../pstack-correct/SKILL.md) |
| Audit agent-facing prose, replace enforceable rules with code and checks, and prune the rest by blinded ablation | [`$pstack-no-prose`](../pstack-no-prose/SKILL.md) |
| Find their way around pstack | `$pstack-poteto-help` |

If a skill directory next to this one is missing from the table, read its frontmatter and route by its description. The `pstack-principle-*` directories are covered under principles below.

Close calls:

- `$pstack-how` explains what the code does. `$pstack-why` explains the reasons. `$pstack-teach` runs one or both and explains the result plainly.
- `$pstack-arena` gives every worker the same brief and merges the best parts. `$pstack-swarm` splits work into slices or a race and returns one report.
- `$pstack-interrogate` reviews the diff. `$pstack-blast-radius` looks for breakage outside the diff and proves the one fact that makes the change safe.
- `$pstack-recall` rebuilds context across recent chats. `$pstack-ketchup` covers only this chat since the user's last message. Resuming one specific chat or branch is the Session pickup playbook.
- `$pstack-figure-it-out` designs one rigorous run. The Autonomous run playbook drives one task to a finish condition.
- `$pstack-correct` starts from recurring agent mistakes and encodes fixes. `$pstack-no-prose` audits existing docs, rules, and skills top-down and deletes prose that fails blinded ablation.

Not in pstack:

- The Cursor driver skills have no port. The driver policy in pstack-poteto-mode's Non-negotiables names the Claude Code equivalents, the `run` skill and a project `verify` skill.
- `/loop` is a Claude Code bundled skill, and the **plugin-dev:skill-development** skill is Claude Code's skill-authoring guidance.
- pstack has no orchestrate skill. If the slash menu shows an orchestrate command, another plugin provides it.

## Playbooks and principles

Playbooks are step lists inside `$pstack-poteto-mode`, not skills, so they have no slash command. Inside `$pstack-poteto-mode`, describing the task picks one, and these phrases name one directly:

- "babysit this pr" or "check on pr 123" runs Babysit. It drives the PR to merge-ready and stops there. It doesn't merge unless the user asks to merge, land, or ship.
- "land the stack" runs Shipping.
- "take over this branch" runs Session pickup.
- "pause safely" runs Pause safely.
- "full autopilot on this queue" runs [Autopilot-full](../pstack-poteto-mode/references/playbook-autopilot-full.md). "stack them, don't ship" runs [Autopilot-stack](../pstack-poteto-mode/references/playbook-autopilot-stack.md). Read the selected playbook's merge rules before explaining what runs unattended.
- "run the eval playbook" runs Eval.

Without `$pstack-poteto-mode`, a phrase such as "babysit this pr" can start pstack's standalone [`$pstack-babysit`](../pstack-babysit/SKILL.md) skill instead. The [Playbooks section](../pstack-poteto-mode/SKILL.md#playbooks) lists every playbook and when it applies. Read [Babysit](../pstack-poteto-mode/references/playbook-babysit.md) or [Shipping](../pstack-poteto-mode/references/playbook-shipping.md) for the port's PR workflow.

pstack has no planning skill. Claude Code's plan mode works alongside it. For work that spans phases or stacked PRs, asking `$pstack-poteto-mode` for a plan runs the [Multi-phase plan playbook](../pstack-poteto-mode/references/playbook-multi-phase-plan.md), which writes the plan and doesn't implement it. For a design question, the Prototype playbook or `$pstack-architect` settles it in code first.

Principles are one-rule skills that `$pstack-poteto-mode` reads and cites in its replies. The user rarely invokes one. They steer with the names instead, as in "apply prove it works. show me the real output." On Claude Code the `pstack-principle-*` leaves are hidden from the slash menu and `$pstack-poteto-mode` reads them by path. On Codex they are left out of the model's skill list and read by path through the [Codex mapping](../pstack-poteto-mode/references/codex-tools.md). Other runtimes may list them in their skill picker. The [Principles index](../pstack-poteto-mode/SKILL.md#principles) lists them.

## Fix a run that went wrong

| Symptom | Fix |
|---|---|
| The mode stopped applying after a few turns | Check the current runtime's routing configuration through the sources under Get set up. Without automatic routing, invoke `pstack-poteto-mode` for each task. |
| A question got treated as the next step of the last task | Say "new task", or say the turn doesn't need the mode. |
| A new model choice had no effect | Read [pstack-setup-pstack](../pstack-setup-pstack/references/runtimes.md) and the current runtime's mapping, then check its sheet location and loading method. |
| Runs cost more than expected | See the cost paragraph under Get set up. |
| A skill didn't load on its own | Read its description and the current runtime's skill-loading instructions. Invoke it explicitly when needed; `$pstack-poteto-mode` doesn't run every skill. |
| Parallel agents overwrote each other | Give each agent its own worktree. |
| An overnight run moved but finished nothing | Read [Autonomous run](../pstack-poteto-mode/references/playbook-autonomous-run.md) and the current runtime's wake mechanism. For a queue, read the selected Autopilot playbook above. Give the run a check that can pass or fail. |
| The reply claims success from a green build | Ask for the real command, flow, stored value, or profile. That's the pstack-principle-prove-it-works principle. |

For a run that drifts, [`references/prompting.md`](references/prompting.md) has one-line steers, and [`references/recipes.md`](references/recipes.md) has prompts to adapt.

## Make pstack my own

- [`$pstack-automate-me`](../pstack-automate-me/SKILL.md) drafts a personal mode skill from the user's own history, to use alongside `$pstack-poteto-mode`.
- [`$pstack-reflect`](../pstack-reflect/SKILL.md) after a session turns its lessons into skill edits the user approves.
- `$pstack-poteto-mode write a skill for <workflow>` runs the authoring playbook. The eval playbook tests a skill change blind.
- Fix a misbehaving skill in its own PR, not inside the feature work where it went wrong.

## Reply

Lead with the answer. Give at most one example prompt in a code block, adapted from [`references/recipes.md`](references/recipes.md) when one fits, then the link to that file. Keep it short unless the user asked for the whole map.
