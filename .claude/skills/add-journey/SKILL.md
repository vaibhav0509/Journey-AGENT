---
name: add-journey
description: Write a hand-written journey JSON for the Journey Agent demo site (or a page added to it), validate it, and cover it with a Playwright test. Use when asked to add, write or try a new journey or walkthrough before the recorder exists.
---

# Add a journey

The format is defined in `packages/step-format/src/index.ts`. Read it first; it is the source of truth.

When a person can click through the task, prefer the recorder (`npm run record`, see README "Record a walkthrough") and only review the draft. Hand-write a journey only for tests or when nobody is at the keyboard; either way, finish with `npm run replay -- --agent <id> --journey <id>` and publish with `--publish`. With a database, a published file only adds a new walkthrough id at the next startup; change an existing walkthrough in the dashboard (README "Dashboard").

1. **Pages.** If the journey needs pages the demo site lacks, add them under `apps/demo-site/` like the existing ones: same `<nav>`, `style.css`, and the widget script tag. Give target elements a `data-testid` or an accessible name.
2. **Journey file.** Write `apps/server/agents/demo/journeys/<journey_id>.json` (file name = `journey_id`). For each step:
   - `selector`: best first. `[data-testid=...]`, then `role=<role>[name="<accessible name>"]`, then `text="<visible text>"`, then CSS. Add the others as `fallback_selectors`.
   - `url_pattern`: the path the step happens on, `*` for any.
   - `destructive: true` for anything that sends, deletes, pays or publishes. It is required, never omit it.
   - `type` steps: `value_source` `static` with a harmless value, or `ask_visitor`. Never target password or card fields.
   - `narration`: one short instruction the visitor reads, e.g. "Click Import contacts to start."
3. **Validate.** Add a case to `packages/step-format/src/index.test.ts` that parses the new file, then `npm test`.
4. **Trigger.** Add a button on the demo site that calls `JourneyAgent.startJourney('<journey_id>')`, and add its intents so the chat can offer it (try it with `npm run dev:mock`).
5. **Test.** Add a Playwright test in `e2e/` that walks it in guide mode. If it has a destructive step, assert that "Do it for me" stops there. Use the `text()` helper in `e2e/walkthrough.spec.ts` for widget text.
6. Run the `verify` skill.
