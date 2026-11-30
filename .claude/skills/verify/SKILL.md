---
name: verify
description: Run every Journey Agent check (typecheck, unit tests, widget build, Playwright e2e) and report pass/fail with the failing output. Use before calling any change done, or when asked to "verify", "run the tests" or "check everything".
---

# Verify

Run from the repo root, in this order, and stop at the first failure:

```sh
npm run typecheck
npm test
npm run e2e
```

`npm run e2e` rebuilds the widget first.

Report:

- One line per check: passed or failed.
- For a failure: the failing test name and the assertion or error lines only, not the whole log.
- The widget size: `ls -l packages/widget/dist/widget.js`. Flag it if it grew by more than 2 KB in this change.

If Playwright says the browser is missing, the pinned version is 1.63.0 (Chromium build 1243): run `npx playwright install chromium`, then re-run.

Never mark a check as passed without running it. Never edit a test only to make it pass; fix the code, or explain why the test was wrong.
