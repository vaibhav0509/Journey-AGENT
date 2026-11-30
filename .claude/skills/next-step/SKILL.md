---
name: next-step
description: Pick the next Journey Agent work item from PROGRESS.md, read the matching Notion plan section, and propose a small, testable slice before writing code. Use when asked "what's next", "continue the build" or "start the next phase".
---

# Next step

1. Read `PROGRESS.md` (Next, Left out, Open decisions) and `AGENTS.md` (rules and safety invariants).
2. Take the first item under **Next** unless the user named another.
3. Fetch the Notion plan (page `424449002dcb80e39c9decb4e7e23b53`) and read the sections that item cites. The plan decides scope; do not add features it doesn't list.
4. If the item depends on an **Open decision** (plan section 8), ask the user for that decision first, with one recommendation and why.
5. Propose the slice in a few lines:
   - What gets built and in which package (new packages go under `packages/` or `apps/`).
   - What is left out, and the matching `// shortcut:` notes.
   - How it is tested: a unit test for logic, a Playwright test for behaviour.
6. After the user agrees, build it, run the `verify` skill, then update `PROGRESS.md`: move done items, add shortcuts and anything left out.

Remember: personal project, no Brevo tooling until the last phase.
