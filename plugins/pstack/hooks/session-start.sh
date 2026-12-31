#!/bin/sh
set -eu

# Resolve an environment home override that accepts absolute paths and a
# leading ~ (and on Windows Git Bash, backslashes, UNC shares, and drive-root
# paths). Relative values that do not start with ~ are ignored because the hook
# runs in the plugin root rather than the harness's launch directory.
resolve_home_dir() {
  dir="$1"
  fallback="$2"
  case "$(uname -s 2>/dev/null || true)" in
    MINGW* | MSYS* | CYGWIN*)
      # Keep any trailing newlines in the path through command substitution.
      dir=$(printf '%s.' "$dir" | tr '\134' /)
      dir=${dir%.}
      case "$dir" in
        //*) ;;
        /*)
          drive=$(cygpath -am . 2>/dev/null) || drive=
          drive=${drive%%/*}
          case "$drive" in
            [A-Za-z]:) dir=$drive$dir ;;
            *) dir= ;;
          esac
          ;;
      esac
      ;;
  esac
  case "$dir" in
    /* | [A-Za-z]:[\\/]*) resolved_home_dir=$dir ;;
    "~" | "~"/*) resolved_home_dir=$HOME${dir#?} ;;
    *) resolved_home_dir=$fallback ;;
  esac
}

# Each runtime's hooks file passes its own name. MiniMax Code runs Claude
# Code's hooks file, so it is known by the MINIMAX_PLUGIN_ROOT it sets.
runtime="${1:-}"
if [ "$runtime" = claude ] && [ -n "${MINIMAX_PLUGIN_ROOT:-}" ]; then
  runtime=minimax
fi

# Literal plugin paths, so a static reader of the hooks files can follow them.
case "$runtime" in
  agy)
    # Antigravity starts hooks in the plugin root.
    sheet="$HOME/.gemini/config/pstack-models.md"
    reader=./skills/setup-pstack/scripts/read-sheet.sh
    ;;
  claude)
    sheet="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pstack-models.md"
    # A sheet committed with the project replaces the user's in that project.
    # Claude Code may start in a subdirectory, so look at the repository root.
    if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
      root=$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null) || root=$CLAUDE_PROJECT_DIR
      [ ! -f "$root/.claude/pstack-models.md" ] || sheet="$root/.claude/pstack-models.md"
    fi
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  minimax)
    # MiniMax Code withholds MINIMAX_DATA_DIR from hooks and its bash tool.
    sheet="$HOME/.minimax/pstack-models.md"
    reader="${MINIMAX_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  codex)
    sheet="${CODEX_HOME:-$HOME/.codex}/pstack-models.md"
    # Codex expands ${CLAUDE_PLUGIN_ROOT} in the command string but may not
    # set it in the hook's environment, so fall back to this script's own
    # location. The root then serves the reader and the mandate below.
    : "${CLAUDE_PLUGIN_ROOT:=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  copilot)
    sheet="${COPILOT_HOME:-$HOME/.copilot}/pstack-models.md"
    reader="${COPILOT_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  muse)
    # On Windows the manifest's PowerShell hook owns Muse. `uname -s` names a
    # Windows sh, busybox-w32's as Windows_NT, and OS covers one without uname.
    case "$(uname -s 2>/dev/null || true)" in
      MINGW*|MSYS*|CYGWIN*|Windows_NT) exit 0 ;;
    esac
    [ "${OS:-}" != Windows_NT ] || exit 0
    sheet="${XDG_CONFIG_HOME:-$HOME/.config}/muse/pstack-models.md"
    reader="${MUSE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  vibe)
    # Vibe sets PLUGIN_ROOT for a plugin hook and runs it in the plugin root.
    : "${PLUGIN_ROOT:=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
    resolve_home_dir "${VIBE_HOME:-}" "$HOME/.vibe"
    sheet="$resolved_home_dir/pstack-models.md"
    reader="${PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  *)
    echo "session-start.sh: unknown runtime '${1:-}' (expected agy, claude, codex, copilot, muse, or vibe)" >&2
    exit 2
    ;;
esac

# A sheet that cannot be decoded counts as missing, so injection stays on.
found=0
if [ -f "$sheet" ] && [ -r "$sheet" ] && normalized=$(sh "$reader" "$sheet"); then
  found=1
else
  normalized=
fi

has_seats() {
  printf '%s\n' "$normalized" | grep -q "^$1:[[:space:]]*[^[:space:]]"
}

quoted() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Puts hooks/orca-cli/orca in front of the Orca CLI for every command this session
# runs, or prints why it cannot. Orca's desktop launchers hand their arguments to
# the CLI that ORCA_CLI_COMMAND names, so a full path gets there too. The launcher
# on an Orca server does not, so PATH covers a bare `orca`.
guard_orca() {
  guard="${CLAUDE_PLUGIN_ROOT}/hooks/orca-cli/orca"
  case "$(uname -s 2>/dev/null || true)" in
    MINGW* | MSYS* | CYGWIN* | Windows_NT) echo 'it does not run on Windows'; return ;;
  esac
  [ -n "${CLAUDE_ENV_FILE:-}" ] || { echo 'Claude Code gave the hook no CLAUDE_ENV_FILE'; return; }
  cli=${ORCA_CLI_COMMAND:-}
  # A session started from a guarded one inherits a guard, perhaps an older copy.
  case "$cli" in */hooks/orca-cli/orca) cli=${PSTACK_ORCA_CLI:-} ;; esac
  # On Linux a bare orca is the screen reader.
  [ -n "$cli" ] || [ "$(uname -s)" != Darwin ] || cli=orca
  [ -z "$cli" ] || cli=$(command -v "$cli") || cli=
  # dash's command -v also finds a folder.
  case "$cli" in /*) [ -f "$cli" ] ;; *) false ;; esac || { echo 'the Orca CLI was not found'; return; }
  printf 'export ORCA_CLI_COMMAND=%s PSTACK_ORCA_CLI=%s PSTACK_ORCA_SHEET=%s\n' \
    "$(quoted "$guard")" "$(quoted "$cli")" "$(quoted "$sheet")" >>"$CLAUDE_ENV_FILE"
  # Elsewhere on Linux a bare orca is the screen reader, which stays as it is.
  [ "$(command -v orca)" != "$cli" ] || printf 'export PATH=%s:"$PATH"\n' "$(quoted "${guard%/*}")" >>"$CLAUDE_ENV_FILE"
}

# T3 Code sets T3CODE_THREAD_ID in its threads. A T3 Code started from an Orca
# terminal inherits Orca's variables. Orca sets ORCA_TERMINAL_HANDLE in its
# terminals and ORCA_STRUCTURED_SESSION in its chat panel. The guard is the
# user's own opt-in, so it stays on when the mandate below is off.
guarded=
unguarded=
if [ "$runtime" = claude ] && [ -z "${T3CODE_THREAD_ID:-}" ] && [ -n "${ORCA_TERMINAL_HANDLE:-}${ORCA_STRUCTURED_SESSION:-}" ] &&
  { has_seats 'orca seats' || has_seats 'orca workers'; }; then
  guarded=yes
  unguarded=$(guard_orca)
fi

# PSTACK_SESSION_HOOK=off reaches sessions whose home starts empty, such as
# Claude Code cloud sessions, where no user sheet survives. Off drops the
# mandate. Antigravity's agent cannot read its sheet, Muse's is never told to,
# and Copilot's read asks for path access, so those hooks go on below to
# inject the sheet's checked lines without the mandate.
off=0
if [ "${PSTACK_SESSION_HOOK:-}" = off ] || printf '%s\n' "$normalized" | grep -qx 'session hook: off'; then
  case "$runtime" in
    agy | copilot | muse) off=1 ;;
    *) exit 0 ;;
  esac
fi

# Antigravity parses stdout as one JSON object with injectSteps. Its sheet sits
# behind Antigravity's system protection boundary, so the hook checks the sheet
# and adds its known role lines to the mandate, and the agent never reads the
# file.
if [ "$runtime" = agy ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS=./hooks LC_ALL=C awk -v found="$found" -v off="$off" \
    -f ./hooks/json.awk \
    -f ./skills/setup-pstack/scripts/sheet.awk \
    -f ./hooks/agy-context.awk
  exit 0
fi

# GitHub Copilot parses stdout as one JSON object. Its sheet sits outside
# Copilot's path sandbox, so the hook checks the sheet and adds its role lines
# to the mandate, and the agent never reads the file. The hooks directory goes
# through the environment, since awk expands backslash escapes in a -v value.
if [ "$runtime" = copilot ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS="${COPILOT_PLUGIN_ROOT}/hooks" LC_ALL=C awk -v found="$found" -v off="$off" \
    -f "${COPILOT_PLUGIN_ROOT}/hooks/json.awk" \
    -f "${COPILOT_PLUGIN_ROOT}/skills/setup-pstack/scripts/sheet.awk" \
    -f "${COPILOT_PLUGIN_ROOT}/hooks/copilot-context.awk"
  exit 0
fi

# Muse reads stdout as plain additional context. Its sheet has no include
# mechanism, so the hook adds the sheet's known role lines to the Muse
# mandate itself, rebuilt from their checked values.
if [ "$runtime" = muse ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS="${MUSE_PLUGIN_ROOT}/hooks" LC_ALL=C awk -v found="$found" -v off="$off" \
    -f "${MUSE_PLUGIN_ROOT}/skills/setup-pstack/scripts/sheet.awk" \
    -f "${MUSE_PLUGIN_ROOT}/hooks/muse-context.awk"
  exit 0
fi

# Vibe reads stdout as one JSON object and adds
# hook_specific_output.additional_context to the session's next user message.
if [ "$runtime" = vibe ]; then
  LC_ALL=C awk -f "${PLUGIN_ROOT}/hooks/json.awk" -f "${PLUGIN_ROOT}/hooks/vibe-context.awk" \
    "${PLUGIN_ROOT}/hooks/session-start-context.md"
  exit 0
fi

if [ "$runtime" = minimax ]; then
  cat "${MINIMAX_PLUGIN_ROOT}/hooks/session-start-minimax.md"
  exit 0
fi

cat "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-context.md"

[ "$runtime" = claude ] || exit 0

if [ -n "${T3CODE_THREAD_ID:-}" ]; then
  if has_seats 't3 seats'; then
    printf '\nThis session runs in T3 Code. Use `%s` for every role, including `t3 seats:`, even if CLAUDE.md imports another sheet. Before `arena` or `interrogate` fans out, read `%s`.\n' \
      "$sheet" "${CLAUDE_PLUGIN_ROOT}/skills/poteto-mode/references/t3-seats.md"
  else
    printf '\nThis session runs in T3 Code, which can also run agents from other providers. `/pstack:setup-pstack` adds them to panels with a `t3 seats:` line.\n'
  fi
  printf 'Several providers can serve the same model, and one may bill an API key. Role lines name models of this session'\''s own provider, so start those with `Agent`, never `delegate_task`. Always give `delegate_task` a `providerInstanceId`. When the user names a model that more than one provider has, ask which provider. Never take the replacement model that a refusal suggests.\n'
# Only in Orca can an Orca worker report back to this session.
elif [ -n "$guarded" ] && has_seats 'orca seats'; then
  printf '\nThis session runs in Orca. Use `%s` for every role, including `orca seats:`, even if CLAUDE.md imports another sheet. Before `arena` or `interrogate` fans out, read `%s`.\n' \
    "$sheet" "${CLAUDE_PLUGIN_ROOT}/skills/poteto-mode/references/orca-seats.md"
  # Claude Code sets sdk-cli for `claude -p`, which Orca cannot wake. The
  # variable is undocumented, so any other value keeps the reference's default.
  if [ "${CLAUDE_CODE_ENTRYPOINT:-}" = sdk-cli ] && [ -z "${ORCA_STRUCTURED_SESSION:-}" ]; then
    printf 'This is a `claude -p` session, so Orca cannot wake it. When a panel runs, stay in the turn as the seats reference says.\n'
  fi
fi

if [ -n "$unguarded" ]; then
  printf '\npstack does not check the provider of Orca workers in this session, because %s. Tell the user before you start one.\n' "$unguarded"
elif [ -n "$guarded" ]; then
  printf '\npstack checks who serves an Orca worker before the Orca CLI starts it, and refuses one that no plan covers and the sheet does not name. When it refuses, report the reason. Never pick another provider, model, or agent yourself.\n'
fi
