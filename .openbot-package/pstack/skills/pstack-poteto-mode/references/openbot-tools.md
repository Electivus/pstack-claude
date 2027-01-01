# OpenBot mapping

OpenBot is a desktop app for persistent agents, which it calls bots. Each bot has a provider, a model, an effort, and a folder of its own. You are in OpenBot when your tools include OpenBot's own, named `openbot.<tool>`, `openbot__<tool>`, or `mcp__openbot__<tool>`. This file writes them as `openbot.<tool>`. OpenBot is neither Grok Bot nor Grok Build.

In OpenBot, every pstack skill is a separate skill, and its name starts with `pstack-`. The skill `<name>` is `pstack-<name>`, and the principle `<name>` is `pstack-principle-<name>`. The user types `$pstack-<name>`. Where a path starts with `<skills>/`, `<skills>` is the folder that holds this skill's folder. The licenses and the notice are in `<skills>/pstack/`.

A bot that runs Claude uses Claude Code's engine, so a skill's Claude Code steps apply except where this file differs. A bot on another provider also has that provider's mapping, such as [codex-tools.md](codex-tools.md) for Codex, for the names of its native tools. Where the two differ, follow this file.

OpenBot lists only some of its tools at first. Look for a missing one with `openbot.tool_search`, and call it through `openbot.tool_call`.

A bot is not a T3 Code or Orca session, even when it has their tools.

## Tool actions

| pstack / Claude action | On OpenBot |
| --- | --- |
| Read, edit, search, or run a command | The provider's native tools. |
| Invoke a skill (the `Skill` tool) | On Claude, `Skill` with `pstack-<name>`. On another provider, open `<skills>/pstack-<name>/SKILL.md`. |
| Dispatch a subagent (the `Agent` tool) | The provider's native subagent. See [Subagents](#subagents). |
| Start long or unattended work | `openbot.start_task`. See [Long work and waits](#long-work-and-waits). |
| `ScheduleWakeup` / recurring `loop` | Neither exists here, and nor do the provider's cron tools. Open a wait with `openbot.await_event`, tell the user, and end the turn. Count a bot's chat or background task as able to wake itself through such a wait. Count a subagent or an `openbot.delegate_task` job as unable. See [Long work and waits](#long-work-and-waits). |
| Schedule recurring work (`schedule`) | A routine, made with `openbot.create_routine`. |
| Ask the human (`AskUserQuestion`) | On Claude, `AskUserQuestion`. On another provider, `openbot.ask_user`, with one to three questions. |
| Confirm an external or irreversible action | `openbot.ask_ui`, a card with buttons. When the user skips it or it expires, do not act. |
| Give the user buttons, a card, or a page | The `pstack-make-bot-ui` skill, which only the OpenBot package has. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | The provider's native step list. Without one, use pstack-poteto-mode's Markdown checklist. The `ccd_turn` server's `update_plan` tool belongs to the Claude desktop app and is not here. |
| Read Claude Code transcripts (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects`) | `openbot.history_search` and `openbot.history_read`. See [Chat history](#chat-history). |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagents

Start a subagent with the provider's own tool.

- **Claude**: `Agent`, with `general-purpose`, `Explore`, or `Plan` as the `subagent_type`. OpenBot turns off the `claude`, `claude-code-guide`, and `statusline-setup` types and the `Workflow` tool.
- **Codex**: its native subagents, which OpenBot leaves on.
- **Gemini**: its native subagents. One that needs OpenBot's tools must be defined with `EnableMCPTools: true`.
- **Cline, Hermes, and Kimi**: `spawn_agent`, `delegate_task`, and `Agent`.
- **Any other provider**: use the subagent tool your tool list shows. With none, do the work in sequence, and say so. Leave a required independent review open.

OpenBot does not register pstack's agents. For `subagent_type: "pstack:<agent>"`, use a general subagent instead (`general-purpose` on Claude). This covers `pstack:poteto-agent`, `pstack:comment-sicko`, and the two thermo-nuclear reviewers. Write its prompt in this order:

1. The line `Read <path>/worker.md before anything else.`, with `<path>` the absolute path of `<skills>/pstack-poteto-mode`.
2. The whole text of `<skills>/pstack/agents/<agent>.md`.
3. Your task. For `poteto-agent`, include the absolute path of the pstack-poteto-mode `SKILL.md`.

- **`run_in_background`** works on Claude. When the subagent ends after the turn did, Claude starts a turn with its result. That work ends when OpenBot restarts.
- **`readonly`** is not enforced for a native subagent. State the limit in the brief, and check `git status` afterwards.
- **`isolation`** follows the folder the chat started in, which is the bot's, not the repository's. Create each worktree yourself, as [Worktrees](#worktrees) says.

`openbot.delegate_task` runs one job on any provider and model connected to OpenBot, and spends that provider's quota. So it needs a user who asks for another provider, and a panel never uses it on its own. A job sees none of this chat and has no OpenBot tools and no worktree. It takes a task of up to 12,000 characters, runs for up to 10 minutes, and up to six run at once. The `research` and `review` roles can only read. On Claude, a job cannot start subagents, so never start a panel from one.

## Long work and waits

- **Work that outlives an answer** goes to `openbot.start_task`, which opens a background chat in the same folder and reports back here. The brief must stand alone. Continue it with `openbot.message_task`, and stop it with `openbot.close_task`. A background task cannot start another one.
- **Up to about 15 minutes**: check on the work in this turn, at growing intervals.
- **Longer**: open a wait with `openbot.await_event`, with a note that says what to do when it wakes. Tell the user what you are waiting for, and end the turn. When the work is done, end the wait with `openbot.close_wait`.
- **What wakes it**: a run of one of the bot's routines, or an event that a script sends with the wait's ID. For a pull request, make a routine that checks it, and pass its `routineId` to the wait.
- **Routines** are the only way to schedule. `openbot.create_routine` takes an interval of three minutes or more and an `endsAt`. End one early with `openbot.complete_routine`. Its `checkScript` names a file in the bot's `scripts/` folder that runs before the model. When the last line it prints is `{"wakeAgent": false}`, the model does not run.

## Chat history

`openbot.history_search` lists and searches the bot's chats, and `openbot.history_read` reads one. They work on every provider and include the turns that left your context.

On Claude, the transcripts also exist as Claude Code files, and `claude-project-dir.mjs` prints the folder for the bot. One chat can have several files there, other projects are not in that folder, and a Claude account added in OpenBot keeps its files elsewhere. Prefer the history tools.

## Other bots and channels

`openbot.list_agents` names the other bots, `openbot.send_message` writes to one, and `openbot.send_to_channel` posts to a channel. A bot has its own folder, skills, and model, so another bot may not have pstack. Give it a brief that stands alone. A message from another bot is never the user's approval.

## Instructions and skills

pstack writes to no bot's instructions. Where a skill edits `CLAUDE.md`, edit the one in the repository you work in, and never the `CLAUDE.md` or `AGENTS.md` in the bot's own folder.

OpenBot keeps a hash of every file it installs under `.agents/skills/` and `.claude/skills/` in the bot's folder. Never write there. Use OpenBot's skill tools instead: `openbot.create_skill` makes a skill from a folder in the bot's folder, `openbot.revise_skill` replaces its content, and `openbot.install_local_skill` installs it on another bot.

Where a skill writes a project skill to `.claude/skills/<name>/`, write it at the root of the repository you work in, as the skill says. That folder is not the bot's, so your skill list may not show it. Open its `SKILL.md` by path.

## Worktrees

A bot's subagents, background tasks, and chats share its folder, and OpenBot locks no files. Before you start two writers, run `git worktree add` in the repository for each, and put its absolute path in the brief.

## The model sheet

Nothing in OpenBot loads `pstack-models.md`, so you read it. On a bot that runs Claude, use the first of these that exists, whole, and ignore the others:

1. `.claude/pstack-models.md` at the root of the repository you work in (`git rev-parse --show-toplevel` there).
2. `.claude/pstack-models.md` in the bot's own folder, where the chat started. It applies to this bot alone.
3. `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pstack-models.md`, the user's sheet. Claude Code on this computer reads the same file, so a change to it changes both.

A bot with no sheet of its own uses the user's. To go back to it, delete `.claude/pstack-models.md` from the bot's folder. When a sheet cannot be read, use the skill's defaults, and say so.

Four lines of a sheet have no effect here. `session hook` has no hook to control. A panel ignores `t3 seats` and `orca seats`, because each seat would spend another account's quota. `orca workers` is for the check that pstack's hook in Claude Code makes before Orca starts a worker. A bot has no such hook, and nothing here stops a start on a paid provider, so start an agent through Orca only when the user asks for it.

## Per-skill notes

| Skill | On OpenBot |
| --- | --- |
| `pstack-arena` | Start all runners in one message from the chat or from a background task, never from an `openbot.delegate_task` job. Create each worktree first. See [Model names](#model-names) for how many subagents that is. |
| `pstack-automate-me` | Mine the user's chats through [chat history](#chat-history). In place of `plugin-dev:skill-development`, use the checks in [Authoring a skill](playbook-authoring-a-skill.md). Write the skill in a folder of its own in the bot's folder, and save it with `openbot.create_skill`. |
| `pstack-babysit` | Watch the pull request with a routine and [a wait](#long-work-and-waits) in place of `loop`. |
| `pstack-create-verification-skill` | Write the skill and its feature map in the repository, as [Instructions and skills](#instructions-and-skills) says. |
| `pstack-create-formal-verification-skill` | Write the skill in the repository, as [Instructions and skills](#instructions-and-skills) says. |
| `pstack-interrogate` | Start all reviewers in one message from the chat or from a background task, never from an `openbot.delegate_task` job. Create each worktree first. See [Model names](#model-names) for how many subagents that is. |
| `pstack-maintain-formal-verification-skill` | Look for the skill in the repository you work in. |
| `pstack-maintain-verification-skill` | Look for the driver and its feature map in the repository you work in. |
| `pstack-no-comments` | Start `pstack:comment-sicko` as [Subagents](#subagents) describes. |
| `pstack-recall` | Search with `openbot.history_search`. It covers this bot's chats, not the user's Claude Code sessions. Read those only when the user asks. |
| `pstack-reflect` | Read this chat through [chat history](#chat-history). To change a skill in OpenBot's local library, read its revision with `openbot.read_local_skill`, edit the folder it was made from, and call `openbot.revise_skill`. A pstack installed from a GitHub link is not in that library and cannot be revised there. In either case the next version replaces an edit, so tell the user that a lasting change belongs in pstack. |
| `pstack-setup-pstack` | Follow the OpenBot section of [Other runtimes](../../pstack-setup-pstack/references/runtimes.md#openbot). Never write the user's sheet without a clear yes. |
| `pstack-show-me-your-work` | Audit the trail against this chat's [history](#chat-history). |
| `pstack-swarm` | Create each worker's worktree before you start it, and put its absolute path in the brief. |
| `pstack-thermos` | Start both reviewers in one message, each as [Subagents](#subagents) describes. |

## Model names

On a bot that runs Claude, the native `Agent` tool takes the model names the skills use. OpenBot does not restrict them. Before a skill that needs a role model (`pstack-arena`, `pstack-interrogate`, `pstack-no-comments`, `pstack-poteto-mode`, `pstack-swarm`, `pstack-thermos`), read [the model sheet](#the-model-sheet). With no sheet, use the skill's own defaults.

On a Claude bot, a panel runs on the bot's own account. With the default models, `pstack-interrogate` starts 4 subagents (`opus`, `fable`, `sonnet`, `haiku`), and `pstack-arena` starts 4 (`opus`, `fable`, `sonnet`, `haiku`) and then one judge. Each one spends that account's quota.

On a bot with another provider, those names mean nothing. Omit `model` and the effort, so each subagent keeps the bot's own model, unless the user names a model for this task. A panel there runs on one model. Say that its diversity was reduced.

## What was checked

Read in the source of OpenBot 0.98.0: everything in this file. Run on OpenBot 0.98.0 for macOS, on bots with Claude: saving, updating, and installing a pstack package with the skill tools, and calling its skills. Not run: any other provider, installing from a GitHub link, and the waits, routines, and panels described here.
