---
name: pstack-principle-migrate-callers-then-delete-legacy-apis
description: "Apply when introducing a new internal API while old callers still exist. Migrate callers and delete the old API in the same wave instead of preserving compatibility layers."
user-invocable: false
---

# Migrate Callers Then Delete Legacy APIs

On OpenBot, read the [OpenBot mapping](../pstack-poteto-mode/references/openbot-tools.md), including its per-skill notes, before following this skill, unless you already read it in this chat.

- Update tests to assert the new contract, and delete tests that only protect pre-refactor implementation details

**When this applies:**
- No external users depend on backward compatibility
- The project can absorb coordinated breaking changes
- The new API is part of a simplification or refactor initiative
