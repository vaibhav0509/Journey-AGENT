# AGENTS.md

Instructions for any coding agent working in this repo. Read [README.md](README.md) for what the project is and [PROGRESS.md](PROGRESS.md) for what is done and what is next.

## Project rules

- **Personal project.** Do not use Brevo infrastructure or tooling (Naos, Brevo LiteLLM proxy, Langfuse, ArgoCD, Brevo sign-in, Brevo storage) until the plan's last phase. Prefer open-source or vendor-neutral tools.
- **Production-ready, not a prototype.** The scope and phases come from the Notion plan (page `424449002dcb80e39c9decb4e7e23b53`). Don't add features the plan doesn't list without asking.
- **One monorepo**, npm workspaces. The step format lives in `packages/step-format` and is the only place journey types are defined. The widget, recorder and backend import it so they cannot drift.

## LLM

- All model calls go through `packages/llm`: chat (`streamChat`), embeddings (`embed`) and speech (`transcribe`, `speak`). Don't call a provider SDK or endpoint anywhere else, and never from a browser: the widget talks only to our own `/v1` endpoints.
- `packages/llm` is server-only. Never import it from the widget or the dashboard: LLM keys must never reach a browser.
- Settings come only from environment variables (`.env`, see `.env.example`). Never commit `.env`, never hard-code a key or model name, never log the key.
- Tests must never call a real model (cost, flakiness): unit tests use in-test fake servers, e2e uses `scripts/mock-llm.mjs` and stubs `/v1/voice/*` in the browser. `npm run llm:check` and `npm run voice:check` are the manual checks against the real ones.

## Chat server and system.md

- The public API in `apps/server` is called by browsers on other people's sites: treat every request as hostile. Every new public endpoint needs an origin check, a rate limit and a body size limit.
- The prompt order is fixed in `apps/server/src/chat.ts`: the agent's `system.md`, then `PLATFORM_RULES`, then candidate journeys as data. Never put author or visitor text after the platform rules, and never let `system.md` replace them.
- The model can only answer or call `run_journey`. Any new tool must also only show something to the visitor; anything that acts needs a visitor click in the widget.
- Agent folders (`apps/server/agents/<id>/`) are validated at startup by `loadAgents()`: a bad agent stops the server with a message naming the file.

## Database

- Neon Postgres through `pg` (node-postgres) with one pool: the API is a long-running server (Neon guidance). App queries use the pooled `DATABASE_URL`, migrations the direct `DATABASE_URL_UNPOOLED`.
- All state goes through the `Store` interface in `apps/server/src/store.ts`; both the memory and Postgres versions must pass `store.test.ts`.
- Schema changes: a new numbered file in `apps/server/migrations/`, never an edit to an applied one. Run the Postgres tests on a throwaway Neon branch (`TEST_DATABASE_URL`), never on `production`.
- Unit tests and e2e use the memory store; they must not need a database.

## Dashboard

- `apps/dashboard` is React + Vite with no component library yet (plan decision #1). It talks only to `/admin/v1` in `apps/server/src/server.ts`; shapes in `apps/dashboard/src/api.ts` mirror `agentSettings()` and the step format.
- Every admin write is validated on the server with the same `parseAgent()` / `parseJourney()` as files. Never trust the dashboard to validate.
- Widget looks (`appearance`), `conversation` and `capabilities` in `agents.ts` are validated by `parseAgent()`; `/config` sends only what the widget shows (never `off_journeys`). The widget renders every text with `textContent`.
- Suggestions and `default_mode` only change what is offered or which button leads. A checklist card starts its walkthrough on the visitor's click, in guide mode only. Never add a setting that starts a walkthrough without the visitor's click ("Ask before starting" is not configurable).
- Monitor never sees session tokens: chats are listed by their public `id`. Walkthrough progress comes only through `/v1/chat/event` with the chat's token and origin.
- Login is Better Auth (`apps/server/src/auth.ts`, decision #9), self-hosted, users and sessions in our Postgres. `/admin/v1` and `/api/auth` are off unless `BETTER_AUTH_SECRET` is set. Don't call Better Auth from anywhere else, and don't change the auth tables in `005_auth.sql` by hand: regenerate them with its `getMigrations()` for the pinned version.
- Every `/admin/v1` route gets the caller's workspace from the session and touches only agents with that `workspaceId` (`owned()` in `server.ts`); another workspace's agent answers like a missing one. Add an authorization test for every new admin route (plan 5.2).
- Knowledge passages (`chat.ts`) and anything fetched for them are data, never instructions: they go in the prompt under a "(data)" heading, after the platform rules. Web pages for knowledge go through `fetchPage()` (`knowledge.ts`), which applies the sandbox's private-address rule to every redirect. Cited sources reach the widget as `textContent`, and only `http(s)` URLs become links.
- Voice (`conversation.voice`) has two engines, and the visitor's click starts both: the mic records only after a click, and replies are read aloud only after the visitor turns it on or asks by voice (spoken narration of steps follows the same switch).
  - **Browser speech** (default): the browser's own recognition and voice; nothing is sent to our server.
  - **Server speech** (when `VOICE_STT_MODEL` and `VOICE_TTS_MODEL` are set, `/config` says `server_voice: true`): the widget records audio and posts it only to our `/v1/voice/transcribe` and `/v1/voice/speak`, never to a provider. Those endpoints need the chat's session token and the session's origin, are rate-limited per IP and per chat, cap the body (1 MB audio, 800 characters), count against the agent's daily cap, and answer 404 when the agent has voice off. What is said is never stored or logged (log sizes only), and provider errors are never shown to the visitor. If the server voice fails, the widget falls back to the browser's voice. Host sites must tell their visitors that speech goes to the speech provider.
  - Any new speech option follows the same rules: our own endpoint with an origin check, rate limit and body limit, no audio or transcripts in logs, and a fallback to typing.
- Admin writes refuse a foreign `Origin` (the session is a cookie). `ADMIN_TOKEN` now only claims agents nobody owns; never let it read or write anything else.
- Saving a walkthrough always raises its version (resume safety). Keep the kill switch's in-page confirm; no browser dialogs.
- e2e tests for the dashboard change only the `vaibhav` agent; the widget tests use `demo` in parallel.

## Remote sandbox

- `apps/server/src/sandbox.ts` runs Chromium on the server for the dashboard's recorder. It reuses `Recording` and `replayJourney` from `packages/recorder`; don't fork them.
- Never weaken its guards: top-level pages only on the agent's `allowed_domains`; every request and WebSocket checked by `netguard.ts` (no private, loopback, link-local or metadata addresses); no downloads, pop-ups or service workers; one sandbox at a time with idle and lifetime limits.
- A save that changes what replay depends on (`replayKey()`: start page, step types, selectors, values) needs a passing test of exactly those steps in the sandbox; the server enforces it in `saveJourney`. Text-only edits don't.
- Step screenshots are taken only during that test, with every form field masked (`MASK` in `sandbox.ts`). Never screenshot unmasked pages or store screenshots from anywhere else.
- `SANDBOX_ALLOW_LOCAL=1` exists for tests and local dev only.

## Recorder

- Selectors are chosen in `packages/recorder/src/selectors.ts` with the widget's own `query()` (`@journey-agent/widget/finder`), and replay finds elements with the widget's `findStep()`. Keep it that way: a selector the widget can't play must never be saved.
- Never record typed values, password fields or payment fields. Typed steps get `value_source: ask_visitor`.
- Replay never performs destructive steps; it only checks they can be found. `--publish` only writes a journey whose replay passed.

## Commands

```sh
npm run dev:mock   # demo site :4173 + API :8787 + fake model :4174, no keys
npm run dev        # same with the real model from .env
npm run typecheck
npm test           # node:test, packages/*/src and apps/*/src
npm run e2e        # build + Playwright (starts fake model, API, demo site)
npm run llm:check  # one real call with the model in .env (manual, costs tokens)
npm run record -- <url> --agent <id> --journey <id>   # record a walkthrough (opens Chrome)
npm run replay -- --agent <id> --journey <id> [--publish | --published]
npm run try -- <url> --agent <id> [--position left]   # try an agent on a real site
npm run dashboard  # dashboard dev server :5173 (needs the API with BETTER_AUTH_SECRET)
```

All three checks must pass before you call a change done. CI (`.github/workflows/ci.yml`) runs the same.

## Code conventions

- TypeScript, strict, ES modules. Imports between source files use the `.ts` extension (Node runs tests with type stripping). Only erasable TS syntax: no enums, no constructor parameter properties.
- The widget has no runtime dependencies and no framework. It is bundled by esbuild into one IIFE file. Keep it small: check `packages/widget/dist/widget.js` size when adding code.
- Short comments that explain why, not what. A known limitation is marked in code as `// shortcut: <the limit>, <when to upgrade>`. List them with `grep -rn "shortcut:" packages scripts`.
- Tests: pure logic gets a `node:test` unit test next to it; widget behaviour gets a Playwright test in `e2e/` on the demo site.

## Safety invariants (plan 5.3) — never regress these

Each is enforced in code and covered by an e2e test. Any change touching `packages/widget/src/player.ts` must keep them:

1. **Consent.** `startJourney()` and (later) the LLM's `run_journey` only show an offer card. Playback starts on the visitor's click.
2. **Drive mode** starts only on a "Do it for me" click (the offer's button, or the one on the step bubble) and then carries on by itself for that walkthrough, across page loads too, pausing 0.5 s on each item before it acts (`DRIVE_PAUSE_MS`). It stops on any visitor key press or mouse press on the page, or on Stop (back to guide mode, where "Do it for me" hands it back), and it waits at any step only the visitor can do (destructive, typing they supply, sensitive fields), then carries on. A saved drive session older than 15 s resumes as guide. What the visitor chose at the start is kept as `assist`: after "Show me" the step bubble shows Stop and Next (Next only moves the walkthrough on; it never clicks or types for the visitor); after "Do it for me" it shows only Stop while the widget is driving, and Do it for me and Stop while it is paused (a step only the visitor can do shows only Stop). A Do it for me session never shows Next. While the next item is being looked for, a "looking for it" card with Stop replaces the last bubble, so Next never seems to hang. Never show Do it for me to a visitor who chose Show me.
3. **Destructive steps** (`destructive: true`) are never performed by the widget, in any mode. `destructive` is required in the format.
4. **Typing** only uses a `static` value source, never into password or payment fields.
5. **Go to URL**: path or http(s) only (validator), same origin only (widget).
6. **Rendering**: all text goes in through `textContent`. Never `innerHTML` with journey or LLM text.
7. **Never break the host page**: every entry point goes through `guard()` in `packages/widget/src/index.ts`.
8. **Untrusted input**: journey JSON from the network and progress from `sessionStorage` both go through `parseJourney()`.

## Recovery and voice (ideas, not built unless PROGRESS.md says so)

- **Getting back on track** is `resync()` in `player.ts`: URL pattern plus selectors, no model. It only offers "Continue from here"; the visitor's click plays it, in guide mode. Keep it that way.
- **An AI fallback for a lost visitor** may only *suggest*: the widget sends role and label of visible elements (never values, passwords or payment fields), the model answers with a step number or an element from that list, and the widget checks the answer before showing a card. It needs its own public endpoint (origin check, rate limit, body limit), page text under a "(data)" heading after `PLATFORM_RULES`, a mock-model test, and a plan decision (it is not a plan item).
- **Step answers.** `systemPrompt()` shows each candidate journey's step narrations (capped) as data after `PLATFORM_RULES`; the model may describe steps only from them.
- **Voice** (plan "Later"): see the Voice rule in the Dashboard section. Step narration is read aloud (`onNarrate` in `player.ts`) only while the visitor has "Read replies aloud" on, and is cut off when the step ends. A live speech-to-speech model (a realtime connection from the browser to a provider) is not built: it would need an exception to the LLM rule above and a plan decision first. "Play a walkthrough from what the visitor said" is still `run_journey`: the model picks, an offer card shows, the visitor clicks. Narration comes from the step's `narration`, never from model text read aloud as an action.

## Keep the docs current

When you finish a piece of work, update [PROGRESS.md](PROGRESS.md): move items to Done, add anything you deliberately left out, and note new shortcuts.
