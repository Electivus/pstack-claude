# Notice

pstack by Lauren Tan, ported by Michael Denyer, from the Electivus fork. MIT License. [NOTICE-skills.md](NOTICE-skills.md) names each source with its copyright and its license: [LICENSE](LICENSE), [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit), and [LICENSE-thermos](LICENSE-thermos). `pstack-make-bot-ui` is only in this package. It is adapted from Lauren Tan's Bot UI skill for Grok Bot, under the same MIT License, which is also in `<skills>/pstack-make-bot-ui/references/LICENSE.md`.

- Source: https://github.com/Electivus/pstack-claude
- Version: 1.100.0

This package is for OpenBot. It is not the pstack of OpenBot's Marketplace. These are its changes to the files of the fork:

- Each skill `<name>` is `pstack-<name>`, in links, commands, paths, and mentions. The command `/<name>` is `$pstack-<name>`.
- A path in the installed plugin, such as `<plugin>/skills/<name>/`, is `<skills>/pstack-<name>/`.
- Each `SKILL.md` links the OpenBot mapping.
- No `SKILL.md` has a `paths` field, which would hide the skill from a bot until it reads a matching file in its own folder.
- `agents/poteto-agent.md` looks for its skill in the skill catalog, not in the plugin folder, and `pstack-poteto-help` gives the public copy of a skill's file in this package, not in the plugin.
- This notice and the index `SKILL.md` are added. Every script and license file is an exact copy.

Not included: the tests of the statechart tool, and what only a plugin uses, such as hooks, manifests, and the extensions for other agents.
