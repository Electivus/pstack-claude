# Other runtimes

The role lines are the same everywhere. What differs is the sheet path, how the runtime loads it, and how you list models. Detect models with the runtime's own tool and never write a slug you have not seen listed. A runtime whose subagent call has no model parameter still gets the sheet, as the record of the user's choice, and applies it where it can. The `session hook` line applies to the Claude Code, Codex, GitHub Copilot, Muse, MiniMax Code, Antigravity, OMP, OpenCode 2, Vibe, Hermes Agent, and Pi Roam plugins and to the pstack Pi extension.

`<codex-home>` is `$CODEX_HOME` when that variable is set and `~/.codex` otherwise.

| Runtime | Sheet | Load | List models | Status |
| --- | --- | --- | --- | --- |
| Claude Code | `<config>/pstack-models.md`, or `.claude/pstack-models.md` at the repository root, which replaces it in that project | `@<config>/pstack-models.md` in `<config>/CLAUDE.md`, or `@.claude/pstack-models.md` in the repository root's `CLAUDE.md` | the `Agent` tool's model parameter | verified live |
| Codex | `<codex-home>/pstack-models.md` | model rows: paste into `<codex-home>/AGENTS.md`; hook setting: read by the plugin | your configured Codex models, see [codex-tools.md](../../pstack-poteto-mode/references/codex-tools.md#model-names) | hook contract tested; discovery verified |
| Pi | `pstack-models.md` in the Pi agent directory, `$PI_CODING_AGENT_DIR` or `~/.pi/agent`, or `.claude/pstack-models.md` at the repository root, which replaces it in that project | read by the pstack Pi extension, model rows and hook setting both; no include line | `pi --list-models`, see [pi-tools.md](../../pstack-poteto-mode/references/pi-tools.md#model-names) and its `pstack-setup-pstack` note | extension contract tested offline; live results in the repository's `docs/pi-equivalence.md` |
| GitHub Copilot (CLI and app) | `${COPILOT_HOME:-~/.copilot}/pstack-models.md` | the plugin hook checks it and injects its role lines at session start; skills-only installs read it with `view` | the `task` tool's `model` enum, see [copilot-tools.md](../../pstack-poteto-mode/references/copilot-tools.md#model-names) | hook contract tested; CLI install smoke-tested |
| Muse | `${XDG_CONFIG_HOME:-~/.config}/muse/pstack-models.md` | the plugin hook reads it and injects its role lines at session start, once hooks are approved; no include line | the model catalog (`muse model-profile show <model>` names each one), see [muse-tools.md](../../pstack-poteto-mode/references/muse-tools.md#model-names) | hook contract tested; plugin install verified |
| MiniMax Code | `~/.minimax/pstack-models.md`, even when `MINIMAX_DATA_DIR` moves MiniMax's data directory, since MiniMax Code withholds that variable from hooks and its `bash` tool | model rows: read by the agent before a role-model skill, or paste into `AGENTS.md` in MiniMax Code's data directory; hook setting: read by the plugin | `mcode provider list` or the `model` slash command, see [minimax-tools.md](../../pstack-poteto-mode/references/minimax-tools.md#model-names) | hook contract tested; plugin load smoke-tested on 0.7.4; no live session |
| Kimi Code CLI | `<KIMI_CODE_HOME>/pstack-models.md`, or `~/.kimi-code/pstack-models.md` when unset | read by the agent before a role-model skill; no hook setting | the `Agent` tool's model parameter when available, see [kimi-tools.md](../../pstack-poteto-mode/references/kimi-tools.md#model-names) | installation and synthetic-provider context delivery checked on Kimi 2.4.1 for macOS; model compliance untested |
| Antigravity (`agy`) | `~/.gemini/config/pstack-models.md` | the plugin's `SessionStart` hook reads it outside Antigravity's protection boundary and injects valid role lines at session start, and reads `session hook: off`, which drops the mandate but keeps the role lines; skills-only installs can paste role lines into `AGENTS.md` or `GEMINI.md` | `invoke_subagent`'s `Model` enum (the tier values `inherit`, `flash_lite`, `flash`, `pro`, plus any specific model display names exposed in the session; defaults to `inherit` for the parent session's active model), see [agy-tools.md](../../pstack-poteto-mode/references/agy-tools.md#model-names) | tested with `agy` 1.5.0 on macOS: plugin install, hook on, hook off before it kept role lines, full skill read and a live subagent reply; Windows untested |
| OMP | `~/.omp/pstack-models.md` (global across profiles; hook only) | read by the OMP plugin for routing | `omp models --kind chat`; model roles use OMP configuration, see [omp-tools.md](../../pstack-poteto-mode/references/omp-tools.md#model-names) | installation, skill access, and the routing toggle checked on OMP 18.16.0 with a synthetic provider; model compliance untested |
| Grok Build | `${GROK_HOME:-~/.grok}/pstack-models.md` | read by the agent before a role-model skill; the `session hook` line does not control the Grok routing hint | the `spawn_subagent` tool's advertised models; use overrides only at the user's explicit request; see [grok.md](../../pstack-poteto-mode/references/grok.md#model-names) | synthetic-provider plugin and skill loading tested |
| OpenCode 2 | `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md` | add the path to the `instructions` array in `opencode.jsonc`; the plugin reads the hook setting directly | the `models` command in the session; see [opencode-tools.md](../../pstack-poteto-mode/references/opencode-tools.md#model-names) | native skill activation and routing tested on 2.2.5 with a loopback provider |
| Vibe | `${VIBE_HOME:-~/.vibe}/pstack-models.md` | the routing hook reads its `session hook` line; the agent reads its role lines | the `[[models]]` aliases in `config.toml`, see [vibe-tools.md](../../pstack-poteto-mode/references/vibe-tools.md#model-names) | native plugin load, routing hook, and subagent registration checked on Vibe 3.2.0 |
| DeepSeek Harness | no role sheet | use the native delegation defaults | `list_subagent_models` when exposed, see [dsh-tools.md](../../pstack-poteto-mode/references/dsh-tools.md#model-names) | skills-only; no SessionStart hook or native pstack extension |
| Freehand | no role sheet | model and effort apply to the session | `freehand models`, see [freehand-tools.md](../../pstack-poteto-mode/references/freehand-tools.md#model-names) | skills-only; discovery and headless invocation verified on 0.1.3 with a loopback provider |
| Hermes Agent | `${HERMES_HOME:-~/.hermes}/pstack-models.md`, one for each Hermes profile | the plugin reads its `session hook` line; the agent reads its role lines | the `model` slash command in the session, see [hermes-tools.md](../../pstack-poteto-mode/references/hermes-tools.md#model-names) | install, routing, `session hook: off`, and skill loading checked on 1.1.0 and 1.1.1 for macOS with a stub model; role models through `advanced-delegation` checked live on a 1.1.1 canary |
| Pi Roam | `~/.config/pi/pstack-models.md` on the machine that runs Pi Roam | the plugin adds the whole sheet to the main conversation's prompt and reads its `session hook` line; no include line | `pi__providers__model_provider__models` in a `codemode` script, see [pi-roam-tools.md](../../pstack-poteto-mode/references/pi-roam-tools.md#model-names) | install, update, routing, `session hook: off`, and skill listing checked on 1.12.0 for macOS with a stub model; model listing checked in a live session; one full `pstack-interrogate` run on live models, and no other skill |
| OpenBot | `.claude/pstack-models.md` in the bot's own folder, or the user's Claude Code sheet, which the two share | read by the agent before a role-model skill; no include line and no hook setting | on a bot that runs Claude, the `Agent` tool's model parameter; other providers keep the bot's model, see [openbot-tools.md](../../pstack-poteto-mode/references/openbot-tools.md#model-names) | package install and skill loading checked on 0.98.0 for macOS with Claude bots; other providers read in the source, not run |
| Gemini CLI | `~/.gemini/pstack-models.md` | `@~/.gemini/pstack-models.md` in `~/.gemini/GEMINI.md` | the `model` slash command in the session | from published docs, no live session |
| Prime Agent | no documented sheet path; Prime's configuration chooses models | | | no live session |

Every runtime uses its row above in place of the Claude Code paths and step 7's include line. A section below exists only for a step change the table cannot express.

## Freehand

Skip steps 1 through 8. To confirm installation, run `freehand skills` and look for `pstack-poteto-mode`. Use Freehand's session model and effort settings. The verification skill offers in steps 9 and 10 still apply.

## Codex

- **Step 3 (map and confirm).** `session` effort requires the current thread's active-turn metadata, which some hosts do not expose. The platform mapping's helper reads it; when it is unavailable, an explicit effort choice is required before dispatching. Offer a fixed default level for those hosts instead of promising automatic inheritance.
- **Step 4 (session hook).** The plugin's `SessionStart` hook injects the mandate as on Claude Code, after the user trusts plugin hooks through `/hooks`.
- **Step 5 (validate).** The effort levels are the `reasoning_effort` values your Codex models accept.
- **Step 7 (wire it in).** Paste the `default effort` line into `<codex-home>/AGENTS.md` with the model rows, but not the `session hook` line: the plugin hook reads that from the sheet.

## GitHub Copilot

Follow [the Copilot setup](../copilot.md); its opening names the steps it replaces.

## Muse

- **Step 4 (session hook).** The native plugin's `SessionStart` hook injects the mandate and the role lines only after the user approves the plugin's hooks with `muse plugins approve pstack`. In step 8, name that command when it has not run yet.

## Pi

- **Step 2 (load current state).** Ask which sheet to configure, as on Claude Code. The project sheet is the same file Claude Code reads. It replaces the agent sheet's `pi models:` line too, so write that line into the project sheet when Pi needs one, and tell the user to commit it.
- **Step 4 (session hook).** The pstack extension adds the mandate to the system prompt at every agent start.

## OpenCode 2

- **Steps 3 and 5 (effort, validate).** The `subagent` tool has no effort field. Skip the effort questions in step 3 and effort validation in step 5, and omit the `default effort` line and `@<level>` suffixes. A variant the user asks for goes in the model ID as `providerID/modelID#variant`.
- **Step 4 (session hook).** The native plugin adds the mandate to root-session model requests.

## Antigravity

- **Steps 2, 6, and 7 (protected path).** `~/.gemini/config/pstack-models.md` sits behind Antigravity's system protection boundary, so agent file tools may be blocked from reading or writing it directly. When reading is blocked, start from `inherit` (or any role lines injected by `SessionStart`). When writing is blocked, print the exact sheet path and full file contents for the user to save; the plugin's `SessionStart` hook injects valid role lines on the next session, so no include line in `AGENTS.md` is needed when the plugin hook is active (skills-only installs can paste the role lines into `AGENTS.md` or `GEMINI.md`).
- **Steps 3 and 5 (effort, validate).** `invoke_subagent` takes a `Model` enum (the tier values `inherit`, `flash_lite`, `flash`, `pro`, plus any specific model display names declared in this session) and no separate effort parameter (thinking level is part of the display name when the model offers one, as in `Gemini Neon (High)`). Skip the effort questions in step 3 and effort validation in step 5, and omit the `default effort` line and `@<level>` suffixes. Validate every real entry against `invoke_subagent`'s declared `Model` enum verbatim, and default roles to `inherit` (or `inherit-parent` / `auto`) unless the user explicitly wants a specific model or fixed tier. The `SessionStart` hook forwards tiers, pstack aliases, and `Gemini`, `Claude`, `GPT-*`, and `Orchestrator (...)` display names; for any other `Model` enum display name, tell the user to put that override in `AGENTS.md` or `GEMINI.md` instead of the sheet.

## Vibe

- **Steps 3 and 5 (effort, validate).** `agents.spawn` has no model or effort field. Skip the effort questions in step 3 and effort validation in step 5, and omit the `default effort` line and `@<level>` suffixes.
- **Step 4 (session hook).** The native plugin's `session_start` hook reads the sheet's `session hook` line.
- **Step 7 (wire it in).** No include line: the hook reads the sheet, and the agent reads its role lines when a role model is needed.

## Hermes Agent

- **Steps 3 and 5 (effort, validate).** `delegate_task` has no effort field. Skip the effort questions in step 3 and effort validation in step 5, and omit the `default effort` line and `@<level>` suffixes. Tell the user that role models apply only through the `advanced-delegation` plugin described in the [mapping](../../pstack-poteto-mode/references/hermes-tools.md#model-names).
- **Step 4 (session hook).** The plugin adds the mandate to the system prompt when a session starts, so a change applies to the next session.
- **Step 7 (wire it in).** No include line: the plugin reads the `session hook` line, and the agent reads the role lines when a role model is needed.

## Pi Roam

- **Step 1 (detect models).** A family name from [Models](../SKILL.md#models) is valid when a listed provider has a model of that family. For any other model, write `<provider name>/<model>`.
- **Step 4 (session hook).** The plugin adds the mandate to the main conversation's prompt. A change to the sheet applies at the next request.
- **Step 5 (validate).** Check a level against the chosen model's `thinkingLevels`.

## OpenBot

These steps are for a bot that runs Claude. On another provider, stop here: a role keeps the bot's own model, which the user changes in the bot's settings.

- **Before step 1.** Do not read the Orca or T3 Code setup. A bot is neither, and their lines have no effect here.
- **Step 2 (choose the sheet).** Ask first who the change is for. Offer **only this bot**, marked as recommended, and **this bot and Claude Code**. The first writes `.claude/pstack-models.md` in the bot's own folder, the one the chat started in. It is the project sheet of a folder outside a repository, and has the same format. The second writes the user's sheet, `<config>/pstack-models.md`, which Claude Code on this computer also reads. Write that one only after a clear yes to this question. No answer, or a yes to anything else, means only this bot. Start from the values of the sheet that applies now, as the [mapping](../../pstack-poteto-mode/references/openbot-tools.md#the-model-sheet) orders them, so the bot's first sheet keeps the user's other choices. The `session hook`, `t3 seats`, `orca seats`, and `orca workers` lines are not retired roles, so do not drop them as one. Step 6 says where they go.
- **Step 4 (session hook).** Skip it. OpenBot has no pstack hook.
- **Step 6 (write the sheet).** Leave the `session hook`, `t3 seats`, `orca seats`, and `orca workers` lines out of a bot's own sheet. In the user's sheet, copy each of them unchanged, because Claude Code reads them. If both Orca lines are lost, Claude Code no longer checks who serves an Orca worker before it starts.
- **Step 7 (wire it in).** Skip it. Write nothing to the bot's `CLAUDE.md` or `AGENTS.md`, not even an `@` line. The agent reads the sheet when a skill needs it.
- **Step 8 (confirm).** Say which sheet applies to this bot now. After a change to the user's sheet, a sheet in the repository or in the bot's folder still wins here, so name it if there is one. To go back to the user's sheet, delete `.claude/pstack-models.md` from the bot's folder.

## Kimi Code CLI

- **Steps 1 and 6 (detect models, write the sheet).** Describe `inherit-parent` and `auto` as omitting `model`: Kimi uses the configured subagent default when present, otherwise the parent's model. Write that meaning in the sheet header. If the `Agent` tool has no `model` parameter, offer only these aliases.
- **Step 2 (load current state).** Preserve model aliases exactly, including ones starting with `claude-`; do not apply the Claude Code family-name rewrite.
- **Steps 3, 4, and 5 (effort, session hook, validate).** Skip step 4, the effort questions in step 3, and effort validation in step 5. Omit effort and `session hook` lines and suffixes from the sheet.
- **Step 8 (confirm).** Explain that routing is controlled by the plugin's enabled state instead of reporting a hook setting.

## Grok Build

Read the [platform mapping](../../pstack-poteto-mode/references/grok.md) first.

- **Step 1 (detect models).** Use the models advertised by `spawn_subagent` and ask the user to confirm choices; the session model selector is supplementary. If the tool exposes no `model` parameter, explain that per-call model selection is unavailable and offer only `inherit-parent` and `auto`; both omit `model`, and configured subagent overrides may still apply. Write that meaning in the sheet header.
- **Step 2 (load current state).** Preserve full `claude-` IDs and validate them against the tool's advertised models instead of rewriting them to family names.
- **Steps 3, 4, and 5 (effort, session hook, validate).** Skip step 4, the effort questions in step 3, and effort validation in step 5. Omit effort and `session hook` lines and suffixes from the sheet. Grok exposes no per-call effort parameter.
- **Step 8 (confirm).** Explain that the enabled plugin supplies a model-followed routing hint that the `session hook` setting does not control.

## OMP

Follow [OMP setup](../../pstack-poteto-mode/references/omp-tools.md#model-names) instead of steps 1 through 8. OMP uses native model roles and agent overrides; its global pstack sheet controls only the session hook.

1. Ask whether main-session routing should be on or off for all OMP profiles.
2. In `~/.omp/pstack-models.md`, replace all `session hook:` lines with one exact `session hook: on` or `session hook: off` line, preserving other lines and the existing encoding.
3. Confirm the global scope and restart the session to clear earlier context.
