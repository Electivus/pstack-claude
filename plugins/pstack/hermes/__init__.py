"""Adds pstack's routing mandate to the system prompt of each new Hermes session.

open-pstack copies this folder to plugins/pstack in the Hermes home, and the skills to skills/pstack.
"""

from pathlib import Path

from hermes_sdk import Plugin, Services
from hermes_sdk.surface import PromptSession

HOOK_OFF = "session hook: off"

plugin = Plugin()


def hook_off(sheet: Path) -> bool:
    """Whether the sheet turns routing off, by the grammar in tests/session-hook-sheets.mjs."""
    try:
        data = sheet.read_bytes()
        text = data.decode("utf-16-le") if data.startswith(b"\xff\xfe") else data.decode("utf-8", "replace")
    except (OSError, UnicodeDecodeError):
        return False
    *ended, last = text.removeprefix("\ufeff").split("\n")
    return last == HOOK_OFF or HOOK_OFF in (line.removesuffix("\r") for line in ended)


def mandate(session: PromptSession, services: Services) -> str:
    # A subagent already has its task from a parent that was routed.
    if session.platform == "subagent" or hook_off(services.profile_home / "pstack-models.md"):
        return ""
    return Path(__file__).with_name("routing.md").read_text(encoding="utf-8")


plugin.system_prompt_section("pstack.routing", mandate)
