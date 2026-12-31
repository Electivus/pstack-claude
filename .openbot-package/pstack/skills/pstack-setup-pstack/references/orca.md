# Orca setup

In [Orca](https://github.com/stablyai/orca), a Claude Code session can add panel members from other providers. They go on the sheet's `orca seats:` line, which the [Orca seats reference](../../pstack-poteto-mode/references/orca-seats.md) defines. The role lines keep naming Claude models, because the `Agent` tool takes no others. This file adds to the steps of the `pstack-setup-pstack` skill. A session with `T3CODE_THREAD_ID` set runs in T3 Code, not in Orca, even when Orca's variables are also set.

- **Step 2 (load current state).** An `orca seats:` or `orca workers:` line is a current choice, not a retired role. Outside Orca, copy it into the new sheet unchanged and skip the rest of this file.
- **Step 3 (map and confirm).** Ask whether `pstack-arena` and `pstack-interrogate` should add a member from another provider. Offer `antigravity`, and another agent only when the user names it. List the agent's models:

  ```shell
  node <skills>/pstack-setup-pstack/scripts/check-seats.mjs --list antigravity
  ```

  The first line names the provider that serves the role lines' Claude models. Show it beside them. Each later line reads `<agent> <provider>/<model> (billing: <billing>) efforts: <levels>`. Show the provider and the billing beside every model you offer. Unless the billing is `subscription`, the seat can cost money. Say so, and write it only after the user agrees to that provider by name.

  A seat joins both panels, beside the models on the `arena runners` and `interrogate reviewers` lines. Outside Orca, only those two lines run. For one Claude Opus and one Gemini Neon in Orca:

  ```text
  interrogate reviewers: opus
  orca seats: antigravity antigravity/gemini-4-neon high
  ```

  Then say that either line also makes pstack refuse any Orca worker start that no plan covers and the sheet does not name. Ask which other agents may start as ordinary workers without joining panels. Those go on an `orca workers:` line, with the same entries and the same approval by provider name. When the user wants the check without panel members or extra agents, write a model that the plan covers:

  ```text
  orca workers: claude claude.ai/opus
  ```

- **Step 6 (write the override sheet).** Put the `orca seats:` and `orca workers:` lines after the role lines. Tell the user that the first of them takes effect in a new session. If there is an `orca seats:` line, check the written sheet:

  ```shell
  node <skills>/pstack-setup-pstack/scripts/check-seats.mjs <sheet>
  ```

  For each `refused` seat, show the reason and the matches, and ask the user which to write. Never choose a match yourself. When the check exits 2, tell the user that the line is unchecked.
