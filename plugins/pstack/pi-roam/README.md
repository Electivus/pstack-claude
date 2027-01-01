# pstack

Sends engineering work to pstack's `poteto-mode` skill. The plugin adds one section to the prompt of each session's main conversation, with three parts:

- the routing text in `routing.md`, unless the sheet says `session hook: off`
- a pointer to the Pi Roam mapping, which says what each Claude Code tool a skill names is here
- your model sheet, `~/.config/pi/pstack-models.md`, when it exists

A change to the sheet applies at the next request. Subagents do not get the section.

## Install

From a clone of [Electivus/pstack-claude](https://github.com/Electivus/pstack-claude), with Pi Roam running:

```shell
node installer/bin/open-pstack.mjs --only pi-roam
```

This installs the plugin and links the skills into `~/.config/pi/skills`, where Pi Roam finds them. The plugin alone does not bring the skills.

## For agents

The section has the key `pstack`. The skills are listed with the others under `skills`. Run the `setup-pstack` skill to write the model sheet.
