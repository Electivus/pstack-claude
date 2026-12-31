# Hermes Agent mapping

pstack's skills are ordinary Hermes skills, in `${HERMES_HOME:-~/.hermes}/skills/pstack/`. They have no prefix: a user types `$pstack-poteto-mode`, and the agent loads `pstack-poteto-mode` with `skill_view`. Where a skill writes `pstack:<name>`, use `<name>`. A small plugin adds the pstack-poteto-mode mandate to the system prompt of each new session, except in subagents, whose parent was already routed. It registers no agent types and no tools.

Hermes can hold some of the tools below back from the tool list. When one is missing, find it with `tool_search` and call it through `tool_call`.

## Tool actions

| pstack / Claude action | Hermes equivalent and boundary |
| --- | --- |
| Read a file (`Read`) | `read_file`, with `offset` and `limit`. |
| Create a file (`Write`) | `write_file`. It replaces a file that exists. |
| Edit a file (`Edit`) | `patch`, with `old_string` and `new_string`. |
| Find files (`Glob`) | `search_files`, with `target: "files"`. |
| Search contents (`Grep`) | `search_files`, with `target: "content"`. |
| Run a shell command (`Bash`) | `terminal`. For a server or a long build, pass `background: true`, and `notify: true` to hear when it exits. |
| Fetch a URL (`WebFetch`) | `web_extract`. |
| Search the web (`WebSearch`) | `web_search`. |
| Invoke a skill (`Skill`) | `skill_view`, with the skill's `name` and no `pstack:` prefix. Its result gives the skill's folder and lists its files. Read one with `file_path`. |
| Dispatch a subagent (`Agent` / `Task`) | `delegate_task`, with one entry in `tasks` for each subagent. |
| Continue or steer a subagent (`SendMessage`) | `delegate_task`, with `action: "steer"` for a running subagent or `action: "continue"` for a finished one, its `subagent_id`, and a `message`. Interactive sessions only. |
| List or stop subagents (`TaskStop`) | `delegate_task`, with `action: "list"` or `action: "stop"`. Interactive sessions only. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | `todo_list`. |
| Ask the human (`AskUserQuestion`) | `clarify`. One-shot runs and subagents do not have it, so return the question in the result there. |
| Wait for or read a background command | `process_manage`, with `action: "wait"`, `action: "poll"`, or `action: "log"`. |
| Stop a background command | `process_manage`, with `action: "kill"`. |
| `ScheduleWakeup` / recurring `loop` | Start `terminal` with `background: true`, `notify: true`, and a command that exits when the condition you are waiting for is met or a time limit passes. The exit starts a new turn in this session. Count an interactive session as able to wake itself while it stays open. Count a one-shot `hermes chat -q` run or a subagent as unable, and keep the work inside the active turn. `cronjob_manage` starts a fresh session that cannot see this chat, so do not use it as a wake-up. |
| Read Claude Code transcripts (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects`) | `session_search`. See [Session history](#session-history). |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

- A `delegate_task` entry takes a `goal` and a `context`, and has no `subagent_type`, `model`, `readonly`, `isolation`, or `run_in_background` field. The subagent sees nothing of this conversation, so put the whole brief, every path, and the output you want in those two fields.
- For `general-purpose`, the brief is enough. For `pstack:poteto-agent`, tell the subagent to load `pstack-poteto-mode` with `skill_view` first. For `pstack:comment-sicko`, tell it to load `pstack-poteto-mode` with `file_path` `references/agents/comment-sicko.md` and follow that file. For the two thermo-nuclear reviewers, name the skill `pstack-thermo-nuclear-review` or `pstack-thermo-nuclear-code-quality-review`.
- Send subagents that should run side by side as entries of one `delegate_task` call. In an interactive session the call returns at once and the results arrive as a later message, so finish what does not depend on them and end the turn. A one-shot run waits inside the call instead.
- Only a subagent's final summary comes back. Ask for the evidence you need in it, or for a file path.
- By default ten subagents run at once (`delegation.max_concurrent_children`), a one-shot run may start two in total (`delegation.oneshot_max_children`), and a subagent cannot start its own (`delegation.max_spawn_depth`). When a skill needs more, run the rest in sequence or in this session, and say so.
- For a read-only reviewer, state the restriction in the brief. Hermes does not enforce it, so check `git status` afterwards.
- For separate worktrees, create them before dispatch and give each subagent its absolute path. With `delegation.worktree_isolation` on, Hermes makes one for each subagent from `HEAD`, without uncommitted changes.
- A background command that a subagent started stops when the subagent finishes. Start a watcher that must outlive it from this session.

## Instructions and skills

Hermes reads one kind of project instruction file, the first it finds of `.hermes.md`, `AGENTS.md`, and `CLAUDE.md`. Where a skill edits `CLAUDE.md`, edit the one this project uses.

Where a skill names `.claude/skills/`, use `.hermes/skills/` at the repository root. Hermes also reads `.agents/skills/` there. It loads either only after the user runs `hermes skills trust` in the project. Personal skills live in `${HERMES_HOME:-~/.hermes}/skills/`. On Windows, Hermes's home defaults to `%LOCALAPPDATA%\hermes`. A project skill replaces the personal one of the same name in that project. A skill added during a session appears in the next one.

Hermes's own background review may edit pstack's skills there, as it may any other personal skill. pstack neither asks for that nor blocks it. An `open-pstack` update keeps a skill that was changed.

## Session history

`session_search` reads past conversations. Pass `query` to search them, with `after` and `before` for a time window, or `session_id` alone to read one. It cannot filter by project. To do that, run `hermes sessions list` or `hermes sessions export` in the shell. The export takes `--cwd`, `--after`, and `--before`.

The current session's ID is in `$HERMES_SESSION_ID` in every `terminal` command. For the turns that were compacted out of this context, export the whole conversation:

```shell
hermes sessions export --format md --lineage logical --redact --session-id "$HERMES_SESSION_ID" <folder>
```

## Per-skill notes

| Skill | On Hermes Agent |
| --- | --- |
| `pstack-arena` | Create each runner's worktree first, then send all runners in one `delegate_task` call. See [Model names](#model-names) for what a panel can vary. |
| `pstack-automate-me` | Mine the user's chats through [session history](#session-history). Write a personal mode under `${HERMES_HOME:-~/.hermes}/skills/` or a project one under `.hermes/skills/`. In place of `plugin-dev:skill-development`, use the frontmatter and checks in [Authoring a skill](playbook-authoring-a-skill.md). |
| `pstack-create-formal-verification-skill` | Write `.hermes/skills/<area>/SKILL.md` at the repository root, and tell the user to run `hermes skills trust` there. |
| `pstack-create-verification-skill` | Write `.hermes/skills/verify/SKILL.md` and its feature map under `.hermes/skills/verify/features/` at the repository root, and tell the user to run `hermes skills trust` there. |
| `pstack-interrogate` | Send all reviewers in one `delegate_task` call. See [Model names](#model-names) for what a panel can vary. |
| `pstack-maintain-formal-verification-skill` | Look for the skill in `.hermes/skills/` and `.agents/skills/`, then in `.claude/skills/`. |
| `pstack-maintain-verification-skill` | Look for the driver and its feature map in `.hermes/skills/` and `.agents/skills/`, then in `.claude/skills/`. |
| `pstack-no-comments` | Dispatch `pstack:comment-sicko` as the [subagent policy](#subagent-policy) describes. |
| `pstack-recall` | Search with `session_search`, or export by `--cwd` when the question is about one project. |
| `pstack-reflect` | Read this conversation through [session history](#session-history). The transcript finder reads Claude Code's folder, so it finds nothing here. To change a skill for the user, edit it in place with `skill_manage`, and do not make a second copy, because two personal skills of one name are ambiguous. Put an edited copy in `.hermes/skills/<skill>/` for the project, where it replaces the personal one. Never edit the plugin under `${HERMES_HOME:-~/.hermes}/plugins/pstack/`, because the next install replaces it. |
| `pstack-setup-pstack` | Follow the Hermes Agent section of [Other runtimes](../../pstack-setup-pstack/references/runtimes.md#hermes-agent). |
| `pstack-show-me-your-work` | Audit the trail against this conversation's [session history](#session-history). |
| `pstack-swarm` | Create each worker's worktree before dispatch and pass its absolute path in the brief. |
| `pstack-thermos` | Send both reviewers in one `delegate_task` call, each told to load its `thermo-nuclear` skill as the [subagent policy](#subagent-policy) describes. |

## Model names

Claude Code model aliases are not Hermes model names, and `delegate_task` has no model or effort field of its own. A child runs on the parent's model, or on the one route that `delegation.provider` and `delegation.model` in `config.yaml` set for every child.

- The model sheet is `${HERMES_HOME:-~/.hermes}/pstack-models.md`. Hermes loads no sheet by itself. Before a skill that needs a role model (`pstack-arena`, `pstack-interrogate`, `pstack-no-comments`, `pstack-poteto-mode`, `pstack-swarm`, `pstack-thermos`), read it.
- A model per task needs Hermes's `advanced-delegation` plugin with `delegation.backend` set to `model_map`. Each `delegate_task` task then also takes one of the options the user named. Pick the option that runs the role's model. Without that plugin, dispatch on the inherited route and say which role lines you could not apply.
- Roles that default to the worker model (`feature, refactoring`): the worker model the user chose.
- Roles that default to the strongest model (`strongest judgment`): the strongest model the user chose.
- Diverse-model panels (`pstack-arena`, `pstack-interrogate`): the adversarial signal comes from model diversity, so give each panel member an option on a different model. If every child runs on one model, report that diversity was reduced.

`$pstack-setup-pstack` writes the sheet. On Hermes, write only models the user confirms from `/model`.
