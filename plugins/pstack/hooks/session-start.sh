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
    # Codex runs both hooks in the session directory.
    if root=$(git rev-parse --show-toplevel 2>/dev/null); then
      project="$root/.codex/pstack-models.md"
      if [ ! -L "$root/.codex" ] && [ ! -L "$project" ] && [ -f "$project" ]; then
        sheet=$project
      fi
    fi
    # Codex expands ${CLAUDE_PLUGIN_ROOT} in the command string but may not
    # set it in the hook's environment, so fall back to this script's own
    # location. The root then serves the reader and the mandate below.
    : "${CLAUDE_PLUGIN_ROOT:=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    plain_root=$CLAUDE_PLUGIN_ROOT
    context=session-start-context.md
    [ "${2:-}" != subagent ] || context=subagent-start-codex.md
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
    plain_root=$MUSE_PLUGIN_ROOT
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
# PSTACK_SESSION_HOOK=off reaches sessions whose home starts empty, such as
# Claude Code cloud sessions, where no user sheet survives.
off=0
if [ "${PSTACK_SESSION_HOOK:-}" = off ] || printf '%s\n' "$normalized" | grep -qx 'session hook: off'; then
  case "$runtime" in
    agy | codex | copilot | muse) off=1 ;;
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

# Both runtimes read plain text.
if [ "$runtime" = codex ] || [ "$runtime" = muse ]; then
  if [ "$off" = 0 ]; then
    if [ "$runtime" = muse ]; then
      LC_ALL=C awk '{ print }' "$plain_root/hooks/session-start-muse.md"
    else
      cat "$plain_root/hooks/$context"
    fi
  fi
  [ "$found" = 1 ] || exit 0
  printf '%s\n' "$normalized" | PSTACK_HOOKS="$plain_root/hooks" LC_ALL=C awk -v runtime="$runtime" -v off="$off" \
    -f "$plain_root/skills/setup-pstack/scripts/sheet.awk" \
    -f "$plain_root/hooks/plain-context.awk"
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
