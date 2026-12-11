# Set up pstack

In this page you install the plugin, pick which models pstack uses, and run your first task. Setup is two commands plus a short conversation.

## Install the plugin

In Claude Code 2.1.292 or later, run:

```text
/plugin marketplace add Electivus/pstack-claude
/plugin install pstack@pstack-claude
```

Claude Code lists this plugin's skills with a `pstack:` prefix, such as `/pstack:setup-pstack`. It also runs a skill by its bare name, such as `/setup-pstack`, and the examples in this guide use that short form. When another plugin or a project skill has the same name, type the prefixed form. Claude Code's own `/loop`, `/run`, `/clear`, and `/compact`, and a project skill such as `/verify`, have no prefix. For another runtime, follow [the README's install section](../../README.md#install), and read [the reference](../reference.md) for how that runtime names a skill.

Claude Code leaves auto-update off for third-party marketplaces, so pstack stays on the version you installed. The README's install section says how to turn auto-update on or update by hand.

## Pick your models

Run:

```text
/setup-pstack
```

[`/setup-pstack`](../../plugins/pstack/skills/setup-pstack/SKILL.md) detects the models you have access to, then asks which sheet to write. The user sheet, `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pstack-models.md`, applies to every project. The project sheet, `.claude/pstack-models.md` at the repository root, replaces the user sheet in that repository. Then it shows you each role (code delegates, judgment, the review panels), and asks what you want. Answer the questions.

Claude Code has no rule files that load on their own, so setup wires the sheet in. For the user sheet, it adds an `@` line that names the sheet to `CLAUDE.md` in the same config directory, `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/CLAUDE.md`. For a project sheet, it adds `@.claude/pstack-models.md` to the repository's `CLAUDE.md`, and you commit both files. Every pstack skill then reads the sheet's lines.

The defaults name Claude model families, not full model IDs. Feature and refactoring delegates run on `sonnet`. Bug fixes, performance work, hillclimbing, and judgment and prose run on `opus`, and the strongest judgment runs on `fable`. The arena and interrogate panels list `opus`, `fable`, `sonnet`, and `haiku`, and `/swarm` workers run on `opus`. Setup also asks for a `default effort` line. Its default, `session`, starts each subagent from your session's reasoning effort. A role can carry its own level after its model, such as `opus @xhigh`, and the levels are `low`, `medium`, `high`, `xhigh`, and `max`.

You only override what you care about. A role with no line in the sheet keeps the skill's default. To restore a default, delete that role's line. A rerun of `/setup-pstack` reads the existing sheet as your current choices, drops lines for roles that no longer exist, rewrites old full model IDs to their family names, and then overwrites the file.

You might be wondering what happens if you want the session's own model. Set a role to `inherit-parent` or `auto` and pstack omits the subagent `model` field, so the subagent inherits your parent session's model. Both values mean the same thing, and neither is a model slug. For the `arena runners` and `interrogate reviewers` panels the value is a list, and one subagent runs per entry, so the list length sets the panel size. The `arena cross-judge pool` is a list too, but arena asks for one judge from it, trying the entries from another family than your session's in list order, and says so when no judge could run. Setup also configures `swarm workers`, the default model for every `/swarm` worker unless a race names a model for each arm.

To put a model from another family in a role, use an Orca seat. A sheet value of `orca/<agent>` runs that role as an Orca worker on the agent's configured model. `orca/<agent>/<model>` names the model, and only that form takes an `@<level>`, such as `orca/codex/<model> @medium`. `orca agent installed` lists the agent ids you can use. [Orca seats](../../plugins/pstack/skills/poteto-mode/references/orca-seat.md) covers the syntax, which seats count as another family, and how a seat reports back.

## Choose whether the session hook routes tasks

The plugin's `SessionStart` hook adds a routing instruction to the session on startup, resume, `/clear`, and `/compact`. With it on, a task that touches more than one file, involves a design choice, or is a bug of unknown cause or a performance issue routes to `poteto-mode` without a prefix. A request that already names its intent, such as TDD, architecture, how, why, arena, or interrogation, goes straight to that skill. The hook is a POSIX `sh` script, so where no `sh` can run it, the session starts without the routing instruction. Setup asks whether to keep it, and the default is on. The answer is the `session hook` line in the sheet. To turn routing off, write `session hook: off` there, or set `PSTACK_SESSION_HOOK=off` in the environment, which wins over the sheet.

## Accept the verification offers, or don't

At the end of setup, `/setup-pstack` looks for a way to prove app behavior in your project, either a project `verify` or `verify-*` skill or an existing harness. If it finds neither, it offers once to generate one with [`/create-verification-skill`](../../plugins/pstack/skills/create-verification-skill/SKILL.md).

Say yes and it writes `.claude/skills/verify/`, a project-local skill that teaches agents to drive your app the way a user does. A project skill named `verify` replaces Claude Code's bundled `/verify`, so every playbook that needs to drive the app can call it. `/create-verification-skill` proves the generated skill works once before handing it over. Say no and setup moves on. You can run `/create-verification-skill` yourself any time. [Verify and ship](./06-verify-and-ship.md#create-a-project-verification-skill) covers it in depth.

If you're new to pstack, say yes. An agent that can check its own work keeps going until the check passes. An agent that can't hands every result back to you to check by hand. Of everything in this guide, the verification skill pays off the most.

Then setup offers once to generate a formal verification skill with [`/create-formal-verification-skill`](../../plugins/pstack/skills/create-formal-verification-skill/SKILL.md), unless the project already has one. Tests check the cases someone thought to write. A formal verification skill checks one key property of your code, such as "a job never runs twice at once", and states its assumptions and scope. A model checker or a proof covers every case in that scope. For the order of events, it can model the design in TLA+ whatever your language. For a property of the code itself, when no code verifier fits your language, it tests the real code with generated inputs, which covers only the cases it ran. Say yes when your code has concurrency, retries, a state machine, or a parser, where a bug is costly and tests rarely reach the case that breaks. Otherwise say no, and run it later if that changes. [Verify and ship](./06-verify-and-ship.md#prove-a-property-with-a-formal-verification-skill) covers it.

After setup, start a new Claude Code session, so the `@` line loads the sheet.

## Keep the cost in check

pstack spends extra tokens on subagents and review panels. That's the price of the rigor. To spend fewer:

- Rerun `/setup-pstack` and pick a lower effort or cheaper models. A strong model in the main session with cheaper, faster models in the code roles is a good split.
- Set a role to `auto` or `inherit-parent` so it runs on the session's own model.
- Shorten the `arena runners` or `interrogate reviewers` list. Each entry runs one subagent.
- Save `/poteto-mode` for work that needs rigor. A small, obvious edit doesn't.

## Run your first task

Pick something real but small, and describe it the way you'd describe it to a colleague:

```text
/poteto-mode add a --json flag to this command. text output stays byte-identical. verify both.
```

Watch the todo list, or `todo.md` in the working directory when the session has no task tool. Its first items are the matched playbook's steps copied in, the Feature playbook for this prompt.

From here you can type normal follow-ups. With the session hook on, a later task that fits the routing rule goes to `poteto-mode` without the `/poteto-mode` prefix. The hook adds the routing instruction again after `/clear` and `/compact`, so routing survives a long session. Type `/poteto-mode` when you want it for a task the rule would not route.

Next: [Route work through `/poteto-mode`](./02-poteto-mode.md).
