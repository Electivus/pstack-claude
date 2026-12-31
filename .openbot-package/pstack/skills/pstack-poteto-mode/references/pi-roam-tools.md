# Pi Roam tool mapping for pstack

pstack skills name Claude Code tools and models. This file gives the Pi Roam equivalent of each. Pi Roam is not the Pi coding agent, which has [a mapping of its own](pi-tools.md).

Tools whose name starts with `pi__` run inside a `codemode` script, as `await tools.<name>(args)`. `return await api("<namespace>")` in a script gives a namespace's signatures, or only its tool names when it is large. `api("<tool>")` gives one tool's. A place can switch any namespace off, so when one is missing, say what you could not do.

## Tool actions

| pstack / Claude action | Pi Roam equivalent |
| --- | --- |
| Read a file | `read` |
| Create a file | `write` |
| Edit a file | `edit` |
| Run a shell command, delete, search, or find files | `bash`. It has no default timeout, so pass `timeout` for a command that may hang. |
| Fetch a URL | `bash` with `curl` |
| Search the web | No built-in tool. Use a search skill or MCP server the user has. |
| Call an MCP tool | Each server is a `codemode` namespace, `mcp__<server>`. |
| Invoke a skill (the `Skill` tool, `/command`) | `read` the skill's `SKILL.md` at the `location` your skills list gives. A skill the user mentions with `@` arrives with its text. |
| Dispatch a subagent (the `Agent` / `Task` tool) | `pi__subagents__tools__spawn`, with a `name` and a `task`. See [Subagent policy](#subagent-policy). |
| Continue or steer a subagent (`SendMessage`) | `pi__subagents__tools__send` |
| Read a subagent's result | It arrives as a message. Do not poll. `pi__subagents__tools__answer` reads the latest one again. |
| List or stop subagents (`TaskStop`) | `pi__subagents__tools__list`, `pi__subagents__tools__stop` |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | Pi Roam has no task tool. Keep the `todo.md` checklist pstack-poteto-mode describes for that case. |
| Ask the human (`AskUserQuestion`) | `pi__things__workspace__ask`, with a `question` and optional `choices`. It returns a receipt at once and the answer arrives as a later message, so end the turn when nothing else can go on without it. |
| Run a background command | `pi__terminals__tools__open` with `wait: "none"`, then `pi__terminals__tools__read` with a `match`. One call waits at most 120 seconds. End with `pi__terminals__tools__close`, because a session's agents can have at most 8 running. |
| `ScheduleWakeup` / recurring `loop` | Pi Roam has no timer tool of its own. Spawn a subagent with `tools: ["bash"]` whose task is to run one blocking `bash` command, which exits when the condition is met or a time limit passes, and to report its output. Leave out `wait` and `once`, which keep the turn open until the answer, and end the turn. The report starts a new one. Count a main conversation as able to wake itself this way. Count a subagent as unable, since it cannot spawn, and keep its work inside the active turn. |
| Read Claude Code transcripts (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects`) | See [Session history](#session-history). |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

- Only the main conversation can spawn, update, or stop subagents. When a skill asks a subagent to dispatch more, have it return that work to the main conversation.
- A subagent starts with its `task` alone, so put the whole brief, every path, and the output you want there. `context: "fork"` starts it from this conversation as it was before the current turn, so what you learned in this turn still goes in the `task`.
- A `name` must be new among the subagents not archived. To give a finished subagent more work, `send` to it. To use its name again, archive it first with `pi__subagents__tools__stop` and `archive: true`. `once: true` archives it by itself.
- There is no `subagent_type`. For `general-purpose`, the brief is enough. For `pstack:poteto-agent`, tell the subagent to read `pstack-poteto-mode`'s `SKILL.md` first. For `pstack:comment-sicko`, tell it to read and follow `references/agents/comment-sicko.md` in the `pstack-poteto-mode` folder. For the two thermo-nuclear reviewers, name the `pstack-thermo-nuclear-review` or `pstack-thermo-nuclear-code-quality-review` skill. Give the full path of each file.
- Every spawn runs in the background, so `run_in_background` needs no equivalent. For parallel work, make all the spawns in one script. When a script needs the answers itself, pass `once: true` and await them with `Promise.all`.
- For `readonly`, pass `tools: ["read", "bash"]`, which leaves out `edit` and `write`. `bash` can still change files, so state the restriction in the task and check `git status` afterwards.
- For `isolation: "worktree"`, create the worktree first and pass its full path as `location: { folder }`. Otherwise the subagents share your folder and can edit the same files.
- `model` and its `thinking` level come from [Model names](#model-names).

## Instructions and skills

Where a skill says to edit `CLAUDE.md`, edit the file this project uses. In each folder down to the working folder, Pi Roam reads the first it finds of `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md`. Instructions for every project go in `~/.config/pi/AGENTS.md`.

Pi Roam does not read `.claude/skills/`. Project skills live in `.pi/skills/` in the working folder, or in `.agents/skills/` there or in any folder above it up to the Git root. Personal skills live in `~/.config/pi/skills/` and `~/.agents/skills/`. Of two skills with one name, the project's is used.

## Session history

Pi Roam keeps conversations in its own store, not in files, so pstack's transcript scripts find nothing here.

- **This conversation:** `pi__context__tools__search` and `pi__context__tools__read`, also for turns compacted out of your context. They return messages and tool names, without tool arguments or results.
- **Other sessions:** `pi__agent_to_agent__messages__list` gives the ones you may reach, and `pi__agent_to_agent__messages__answer` with `entries` reads the final answers among one's newest entries. Only the main conversation has these two. There is no search across sessions. When that is not enough, ask the user, and say what you could not read.

## Per-skill notes

| Skill | On Pi Roam |
| --- | --- |
| `pstack-arena` | Create each runner's worktree, then spawn all runners in one script. See [Model names](#model-names) for the panel. |
| `pstack-automate-me` | Mine what [session history](#session-history) can reach, and ask the user for the rest. Write a personal mode under `~/.config/pi/skills/` or a project one under `.pi/skills/`. In place of `plugin-dev:skill-development`, use the frontmatter and checks in [Authoring a skill](playbook-authoring-a-skill.md). |
| `pstack-create-formal-verification-skill` | Write `.agents/skills/<area>/SKILL.md` at the repository root. |
| `pstack-create-verification-skill` | Write `.agents/skills/verify/SKILL.md` and its feature map under `.agents/skills/verify/features/` at the repository root. |
| `pstack-interrogate` | Spawn all reviewers in one script. See [Model names](#model-names) for the panel. |
| `pstack-maintain-formal-verification-skill` | Look for the skill in `.agents/skills/` and `.pi/skills/`, then in `.claude/skills/`. |
| `pstack-maintain-verification-skill` | Look for the driver and its feature map in `.agents/skills/` and `.pi/skills/`, then in `.claude/skills/`. |
| `pstack-no-comments` | Dispatch `pstack:comment-sicko` as the [subagent policy](#subagent-policy) describes, in this folder and not a worktree, which would lack uncommitted changes. |
| `pstack-recall` | Use [session history](#session-history), and lean on the shared record in `git`, `gh`, and the tracker, since other sessions are only partly readable. |
| `pstack-reflect` | Read this conversation through [session history](#session-history). Never edit an installed pstack skill: `~/.config/pi/skills/` holds links to `open-pstack`'s copy, which the next install replaces. After approval, copy the skill folder to `.pi/skills/<skill>/` for a project copy, which Pi Roam uses in place of the installed one. For a personal copy, replace the link in `~/.config/pi/skills/` with the edited folder. `open-pstack` keeps a folder it finds there. |
| `pstack-setup-pstack` | Follow the Pi Roam section of [Other runtimes](../../pstack-setup-pstack/references/runtimes.md#pi-roam). |
| `pstack-show-me-your-work` | Check the trail against this conversation's [session history](#session-history), and rerun the commands it cites, since tool results are not in it. |
| `pstack-swarm` | Create each worker's worktree before dispatch and pass it as `location`. |
| `pstack-teach` | `pi__model_tools__tools__generate_images` makes pictures when `pi__model_tools__tools__models` lists an image model. Otherwise draw with Mermaid. |
| `pstack-thermos` | Spawn both reviewers in one script, each told to read its `thermo-nuclear` skill. |
| `pstack-why` | List MCP servers from the `mcp__` namespaces `codemode` shows, not from `.mcp.json` or `claude mcp list`. |

## Model names

`spawn` takes `model: { provider, model, thinking }`, which needs all three, and refuses a model no provider here offers. List them with `pi__providers__model_provider__models`, and pass a `query` such as `opus` to shorten the list: `provider` is a row's `provider` ID, `model` is a model's `model`, and `thinking` is one of its `thinkingLevels`. A level the model lacks is not refused. It runs at the nearest one.

- A Claude family name (`opus`, `fable`, `sonnet`, `haiku`) means the newest model of that family in the list, and not a variant such as `-fast`. Prefer the provider this session runs on. When only another one lists it, use that one and say which, since it may bill you separately.
- Any other value is `<provider name>/<model>`, as in `Anthropic/claude-opus-5-6`. The part before the first `/` is the provider's `name`, since its ID differs on each Pi.
- A value's `@<level>`, else the sheet's `default effort`, is `thinking`. For `session`, or with neither, pass the level that `pi__sessions__session__config({})` answers for this conversation.
- `inherit-parent`, `auto`, or a family no provider lists: leave `model` out, and the subagent runs on this conversation's model and level. To give it another level, pass the `provider` and `model` that `pi__sessions__session__config({})` answers, with that `thinking`. For a family that is missing, say so.
- Diverse-model panels (`pstack-arena`, `pstack-interrogate`): the adversarial signal comes from model diversity, so keep the members on different models. If one model is all you can reach, vary `thinking` and report that diversity was reduced.

The sheet is `~/.config/pi/pstack-models.md`. The plugin adds it to the main conversation's prompt, so there is no include line. The `pstack-setup-pstack` skill writes it.
