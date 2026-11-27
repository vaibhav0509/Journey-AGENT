# CLAUDE.md

@AGENTS.md

## Claude Code specifics

- Project skills live in `.claude/skills/`:
  - `verify` runs every check and reports results.
  - `add-journey` writes a hand-written journey for the demo site and tests it.
  - `next-step` picks the next item from PROGRESS.md and plans it against the Notion plan.
- The Notion plan is reachable through the Notion connector (page `424449002dcb80e39c9decb4e7e23b53`). Read the relevant section before building a new component. Cite the section in code comments where a rule comes from the plan (for example `plan 5.3`).
- Don't commit or push unless asked. When asked, use plain commit messages that say what changed and why.
