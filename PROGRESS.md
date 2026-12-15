# Progress

Last updated: 2026-11-27. Phases follow the Notion plan, section 7.

## Done

### Slice 1: walkthrough playback on the demo site (plan Phase 2, partly)

- [x] Monorepo (npm workspaces), strict TypeScript, CI workflow (typecheck, unit tests, Playwright).
- [x] `packages/step-format`: journey and step types, `parseJourney()` validator for untrusted JSON, `matchUrlPattern()`. 5 unit tests.
- [x] `packages/widget`, one file built with esbuild:
  - [x] Offer card; nothing plays until the visitor clicks **Show me**.
  - [x] Guide mode: cursor, highlight ring with dimmed page, step bubble (Stop, Next, Do it for me).
  - [x] "Do it for me": the widget clicks or types one step, then goes back to guide mode (changed 2026-12-11, after how the Karumi agent behaves); visitor key input also switches back to guide mode.
  - [x] Destructive steps are highlight-only in every mode. Typing only from a static value, never into password or card fields.
  - [x] Element finder: CSS, `role=x[name="y"]` and `text="y"` selectors, fallbacks, visible, enabled and not-covered checks, waits with timeout.
  - [x] Resumes across full page loads and SPA route changes, pinned to the journey version it started (stored in `sessionStorage`, expires after 30 min).
  - [x] A click away from the highlighted item is ignored (changed 2026-12-11; it used to end the walkthrough). Stop leaves a Paused card with "Pick up where we left off".
  - [x] Narrow screens get the journey as a numbered list, no cursor.
  - [x] Shadow DOM, text-only rendering, screen-reader live region, keyboard buttons, reduced motion.
  - [x] Every entry point wrapped so the widget never throws into the host page.
- [x] `apps/demo-site`: 3-page demo shop.
- [x] Playwright: guide mode end to end, drive mode stops at the destructive step, off-route click, Stop, narrow screen.

### Slice 2: LLM connection (part of plan Phase 3, section 5.5)

- [x] `packages/llm`: `streamChat()` over any OpenAI-compatible chat completions endpoint (cloud or Ollama).
  - [x] Streams text, assembles fragmented tool calls, returns token usage.
  - [x] Timeout per call, one retry on transient errors (network, timeout, 408, 429, 5xx), then an optional fallback model. No retry after output has started, and none after a cancel.
  - [x] Invalid tool-call JSON comes back as `args: null` for the caller to reject (plan 5.5 Tool-call validation).
- [x] Settings from environment only: `.env.example` with placeholders; placeholder values are refused with the names to set. `.env` git-ignored.
- [x] `npm run llm:check`: one real call to confirm the connection.
- [x] 9 unit tests against a mock server (no real model calls).
- [x] Provider chosen: OpenRouter (`https://openrouter.ai/api/v1`), model `nvidia/nemotron-3-ultra-550b-a55b:free`, set in `.env`. Uses the existing OpenAI-compatible client; no OpenRouter SDK needed.
- [x] Key added; `npm run llm:check` connected (2026-11-27, about 1.1 s for a one-word reply).
- [x] Checked through the chat API with the real model: "How do I import my contacts from a CSV file?" returned the `import-contacts` offer (tool calling works); "What can you help me with?" returned a text answer following `system.md`. About 4 s and 650–720 input tokens per message.

### Slice 3: chat backend (plan Phase 3, sections 5.2 and 5.5)

- [x] `apps/server`, plain `node:http`, no framework dependency:
  - [x] `POST /v1/chat/start`: checks the page origin against `allowed_domains` and the kill switch; returns a random 256-bit session token bound to agent and origin, 30 min idle expiry.
  - [x] `POST /v1/chat/message`: streamed server-sent events (`text`, `offer`, `error`, `done`); origin must match the session; one reply at a time per session; stops the model call when the visitor disconnects.
  - [x] Limits per agent (`agent.json`): message length, turns per session, requests per minute per IP and per session, daily token cap. Hitting a cap returns a fixed message and logs an alert. Body size capped at 16 KB.
  - [x] `GET /v1/agents/{id}/config` (kill switch) and `GET /v1/agents/{id}/journeys/{journey_id}`, CORS only for allowed origins.
  - [x] Structured JSON logs per message: agent, model, tokens in/out, duration. Model errors are logged and the visitor sees a friendly message.
- [x] **Per-agent `system.md`**: each agent folder has a `system.md` the author writes. The prompt is `system.md` + fixed platform rules (cannot be overridden) + candidate walkthroughs as data. Empty or over 20,000 characters is refused at startup.
- [x] `run_journey` tool: offered only for the candidate journeys (by enum); the server re-checks the id; a valid call becomes an `offer` event, never an action. The turn is stored with its tool result so the conversation stays valid.
- [x] Journey candidates: top 5 by keyword overlap with the question.
- [x] Widget: chat panel (launcher, streamed replies, offer card in the chat, "Show me" starts guide mode), journeys loaded from the API, kill switch renders nothing.
- [x] `scripts/mock-llm.mjs` (fake model), `npm run dev:mock` / `npm run dev`, API restarts when agent files change.
- [x] Tests: 11 server unit tests (sessions, origins, offers, invalid tool calls, limits, caps, errors, kill switch, prompt order), 2 new Playwright chat tests. Totals: 25 unit, 7 e2e.

### Slice 4: agent on vaibhav0509.com, injected (demo step 1)

- [x] Site checked in a real browser: Next.js on Vercel, no Content-Security-Policy, stable anchors `#work` and `#contact`, clear button labels; no `data-testid`s.
- [x] Agent `vaibhav`: `system.md` written only from the site's own text (please review and edit), allowed on `www.vaibhav0509.com` and `vaibhav0509.com`.
- [x] Walkthroughs: `see-work` (3 steps), `try-editor-demo` (3 steps, reset is destructive), `contact` (3 steps).
- [x] `npm run try -- <url> --agent <id>`: opens the real site with the widget injected and the local API behind it.
- [x] Widget: `data-position="left"` (the site's mascot uses the bottom-right corner); settings can also come from `window.JourneyAgentConfig`; Send is disabled while a reply streams (a second question was silently dropped before).
- [x] Verified on the live site with the real model (2026-11-27): a question about Vaibhav got a correct text answer; "show me his best project" and "try the editor demo" got offers; `see-work` played all 3 steps; "Do it for me" on the editor demo added a block and stopped at reset. Replies took 2–5 s, about 1,200–1,400 input tokens each.
- [ ] Not verified: the `contact` walkthrough end to end, mobile width on the site.

### Slice 5: recorder, local sandbox (plan Phase 4, section 5.4)

- [x] `npm run record`: opens any site in Chrome with a recording bar (Pause, Undo last, Finish) and a hover trace showing the selector that would be saved and whether it is unique.
- [x] Captures clicks (on the real button/link, not the inner span), typed fields and Enter. Typed values, password and payment fields are never recorded; typed steps become `ask_visitor`.
- [x] Selectors best first: test id, id (generated ids skipped), role + name, visible text, link target, CSS path; each must match exactly one element; up to 3 fallbacks. Chosen with the widget's own `query()`.
- [x] Destructive pre-flag by keyword (send, delete, pay, confirm, reset, …), URL patterns with ids turned into `*`, page language, default narrations.
- [x] Drafts saved to `agents/<id>/drafts/` (the server never serves drafts), version = published + 1, validated with `parseJourney`. New optional `start_url` in the journey format.
- [x] `npm run replay`: plays a draft or published journey with the widget's `findStep()`, reports per step (main or fallback selector, time), never performs destructive steps, stops at a failed `stop` step, exit code 1 on failure. `--publish` writes the journey only when replay passed.
- [x] Verified on vaibhav0509.com (2026-11-27): all 3 published walkthroughs replay cleanly (including `contact`, not checked before); a scripted recording there chose role + name selectors with fallbacks, pre-flagged reset as destructive, and replayed cleanly.
- [x] 4 Playwright tests: recording output and privacy (no values, no password fields), Pause/Undo/Finish, replay pass, fallback and failure reporting.

### Slice 6: ready to deploy on Railway (demo step 3, partly)

- [x] `Dockerfile` (Node 24, builds the widget, prunes dev dependencies) and `.dockerignore` (keeps `.env` and drafts out of the image). Same pattern as the RAG-Assistant backend on Railway.
- [x] The API serves the built widget at `GET /widget.js` (per-IP limit, 5 min cache), so one Railway service is the whole backend.
- [x] `TRUST_PROXY=1`: rate limits use `X-Real-IP`, which Railway sets to the visitor's IP. Without it all visitors behind the proxy would share one limit. Unit test covers trusted and untrusted.
- [x] Checked by running the image steps on a clean copy (Docker was not running): `/health`, `/widget.js` and per-visitor limits work. The image itself has not been built.
- [ ] Deploy on Railway, set variables, add the script tag to the site (see README "Deploy").

### Slice 7: database, part 1 (plan Phase 1, decision #5: Neon)

- [x] Neon project linked (`neon.ts`, `.neon`), `DATABASE_URL` / `DATABASE_URL_UNPOOLED` in `.env`.
- [x] `pg` driver, one pool; SQL migrations in `apps/server/migrations/`, applied at startup over the direct URL with an advisory lock (safe if two instances start).
- [x] `Store` interface (`apps/server/src/store.ts`) with memory and Postgres versions: chat sessions (with turns and a busy lock that clears itself after 2 min if a reply crashed) and daily token totals. Redeploys no longer end chats or reset the daily cap.
- [x] Tests: the same store checks run against memory always and Postgres with `TEST_DATABASE_URL` (passed on a throwaway Neon branch, since deleted). End to end on `production` (2026-11-27): chat, restart the API, same token continues and the model remembers the first question; rows checked in the database.
- [ ] Railway: add `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to the service variables and redeploy.
- [ ] Rest of Phase 1: login and workspaces (decision #9), agents and journeys in the database, error tracking.

### Slice 8: dashboard, first version (plan Phase 5, without login)

- [x] Agents and walkthroughs in Postgres (`002_agents.sql`); agent folders seed the store at startup and never overwrite what it has. Same `parseAgent()` validation for files, database rows and the dashboard.
- [x] Admin API `/admin/v1` (list, get, create/replace agents; save/delete walkthroughs), off without `ADMIN_TOKEN`, token compared in constant time, 120 requests/min per IP, 256 KB bodies. Each walkthrough save bumps its version.
- [x] `apps/dashboard` (React 19, Vite 8, no component library): token gate, agent rail, Instructions (`system.md`), Settings (name, websites, limits), kill switch with in-page confirm, Walkthroughs drawn as a route (narration, visitor-only step, if missing), Embed snippet, new agent. Light and dark, works at phone width. Served by the API at `/dashboard` with a strict CSP.
- [x] Tests: admin API unit test; store tests for agents (memory, and Postgres on a throwaway Neon branch, since deleted); 3 Playwright tests (wrong token, step edit is live with a new version, kill switch). Totals: 29 unit (+3 with a database), 14 e2e.
- [ ] Railway: set `ADMIN_TOKEN`, push, redeploy; then open `/dashboard`.
- [ ] Next for the dashboard: draft/publish/rollback with the replay gate (plan 5.7), login (decision #9).

### Slice 9: remote sandbox recorder in the dashboard (plan 5.4 remote option)

- [x] `apps/server/src/sandbox.ts`: Chromium on the server (Playwright), JPEG screencast over server-sent events, mouse/scroll/keys/paste from the dashboard, the existing `Recording` (with the in-page Pause / Undo / Finish bar) and `replayJourney`. Finish, replay in the same browser, keep recording, publish (only after a passing replay; saved as a new version), discard.
- [x] Guards: start page and top-level pages limited to the agent's websites; `netguard.ts` blocks private, loopback, link-local, CGNAT and metadata addresses for every request and WebSocket (unit-tested); no downloads, pop-ups, service workers or dialogs; one sandbox at a time, 10 min idle / 30 min total; inputs validated; separate input rate limit.
- [x] Dashboard: "Record a walkthrough" (setup, live browser with address bar, back, reload, live route of steps with not-unique warnings, replay results per step, publish).
- [x] Docker image installs Chromium (`playwright install --with-deps chromium`). Not built locally (Docker not running); first build is on Railway.
- [x] Tests: sandbox route checks (bad start page incl. metadata IP and file://, bad id, no publish without replay), netguard tests, and an e2e test that records, replays and publishes through the dashboard on the demo site. Totals: 32 unit (+3 with a database), 15 e2e.
- [x] Forms say what is missing ("Give the walkthrough a title first.") instead of a silently disabled button; e2e test added (16 e2e).
- [x] Deployed to Railway (dashboard bundle with the recorder confirmed live). Not yet confirmed: Chromium starting there and its memory use.
- [ ] Record a real walkthrough on vaibhav0509.com through the deployed sandbox.
- [x] Notion plan updated with a section 11 "Progress" (2026-11-27).

### Slice 10: test chat in the dashboard (plan Phase 5)

- [x] "Test chat" tab: talk to an agent with its saved instructions and walkthroughs, without embedding it, also while it is off. Offers show as a card (title and step count); they can't be played there, since there is no site.
- [x] `POST /admin/v1/agents/<id>/chat`: same `runTurn()`, prompt order, tool validation and daily token cap as visitors; tokens counted. Stateless: the dashboard sends the chat so far as plain text (user/assistant only, checked); offers in history are kept as text only.
- [x] Tests: server unit test (token, unknown agent, bad history, disabled agent answers, history order, offer); e2e (text reply, offer card, new chat). Totals: 33 unit (+3 with a database), 17 e2e.

### Slice 11: walkthrough editor with the browser beside it (plan Phase 5, 5.4; layout after the Karumi journey editor)

- [x] Recorder and editor merged: steps on the left (title, description, intents as chips, start page; per step: bubble text, stops if it fails, only the visitor does this, reorder, remove), sandbox browser on the right with **Browse** / **Record** / **Test**.
- [x] Sandbox lag fixed: queued mouse moves were sent one by one, so clicks waited behind them. Moves now replace each other and wheel deltas add up while a request is in flight.
- [x] Server gate: a save that changes `replayKey()` (start page, types, selectors, values) needs a passing sandbox test of exactly those steps; text-only edits save directly. Unit-tested both ways.
- [x] Masked step screenshots (plan 5.4/Phase 5): taken during Test, form fields masked, recording bar hidden; saved with the steps they belong to (`003_screenshots.sql`, keyed by what the step points at, so text edits keep them); shown as thumbnails with the element outlined. Store test passed on memory and on a throwaway Neon branch (since deleted).
- [x] e2e: record two steps, edit text, Save blocked until Test passes, Test, Save, screenshots stored.
- [x] The sandbox adds the agent's widget to every page it opens (like the snippet; skipped when the site has its own tag), calling the API at the address the dashboard used. Hidden in Record and during Test, so it never becomes a step or shows in screenshots. Checked on vaibhav0509.com locally (the dev-only browser flag lets the public site reach localhost; on Railway the API is public).

### Slice 12: widget design (not in the plan; asked for on 2026-11-30, after the Karumi design screen)

- [x] Per-agent `appearance`: colour, layout (window or side panel), side, chat button (icon or text + label), greeting bubble (once per visit), message box text, caption, hidden pages (`/x` or `/x/*`). Validated in `parseAgent()`, sent with `/config`, so no snippet change; `data-position` still wins.
- [x] Widget: accent colour via a CSS variable; styles through a constructed stylesheet (works on sites whose CSP blocks inline styles; `<style>` fallback). Size 18.2 → 20.7 KB.
- [x] Design tab with a live preview: `preview.html` runs the real widget with `data-preview`, which only draws a sample chat from settings posted by the parent page (no network). Dashboard CSP is now `frame-ancestors 'self'` for that frame.
- [x] Tests: appearance validation and config (unit), hidden pages (unit), Design tab preview + save reaching `/config` (e2e). Totals: 34 unit (+3 with a database), 18 e2e.
- [ ] Not done from the Karumi screens: centered layout, orb/card launchers, logo upload, voice, gradient colours, movable launcher, height. (Waiting phrases, title and subtitle: Slice 15.)

### Slice 13: suggest walkthroughs (not in the plan; asked for on 2026-11-30, after the Karumi Conversation and Capabilities screens)

- [x] Per-agent `conversation`: opening messages (up to 3), suggested questions as buttons (up to 6), other messages per page (first matching path wins), and a get-started checklist (up to 8 items, each linked to a walkthrough). Validated in `parseAgent()`, sent with `/config`; checklist items of deleted walkthroughs are left out there.
- [x] Per-agent `capabilities`: walkthroughs switched off (kept, never offered by the chat), "only walkthroughs that start on the visitor's page" (the widget sends `location.pathname` with each message; `offerable()` filters before candidates are picked), and which offer button leads ("Show me" or "Do it for me").
- [x] Safety kept: a checklist item or suggestion only shows the usual offer card; "Do it for me" as the default only moves that button first, and it still needs the visitor's click (plan 5.3 Consent and Drive mode). "Ask before starting" is shown in the dashboard as always on, not as a setting.
- [x] Checklist ticks: the player reports finished walkthroughs; ticks live in the visitor's `localStorage` only.
- [x] Dashboard: Conversation tab (with the live preview) and Capabilities tab.
- [x] Tests: validation, `/config`, `offerable()` (unit); widget `forPage` (unit); starters, suggestion click, drive-first offer, checklist offer and tick (e2e, `/config` rewritten in the test); dashboard save reaching `/config` (e2e).

### Slice 14: Monitor (plan Phase 3 step telemetry, without a separate `/events` service)

- [x] `POST /v1/chat/event` `{journey_id, status, step}` with the chat's bearer token: same origin check as messages, own per-IP and per-chat limits, 1 KB body, the walkthrough must be one of the agent's and the step in range. Statuses: started, step, done, stopped, failed.
- [x] The widget keeps the chat token in `sessionStorage` (per tab), so progress on later pages still reaches the chat; it reports only for visitors who chatted. Sent with `keepalive` so a step that navigates doesn't cancel it.
- [x] Chats get a public id (`004_monitor.sql`, with `created_at` and `progress`), so the dashboard never sees session tokens. Kept 30 days (was 1 day after expiry).
- [x] Monitor tab: newest 100 chats with start time, active or ended, message count, walkthroughs offered and how far each got; click a row for the transcript.
- [x] Fixed on the way: page loads (`/config`, journeys) shared the per-IP counter with chat messages, so a visitor who loaded many pages could be refused a chat. Reads now have their own counter.
- [x] Tests: event endpoint (unit), store listing and progress on memory and on a throwaway Neon branch (since deleted, migration 004 ran on a copy of production), Monitor e2e (a visitor chats and starts a walkthrough on the demo site; the row and transcript show).
- [ ] Not done from the Karumi screen: language per chat, filters, paging, CSV export.

### Fixes after going live (2026-11-30)

- [x] "Sorry, I can't reach the assistant" after 30 idle minutes: the kept chat token had expired, and the 401 had no CORS headers, so the browser hid it as a network error and the widget never started a new chat. Expired-session 401s now carry CORS headers (they hold nothing private). Server test + e2e (stale token in storage → reply).
- [x] The greeting bubble stayed over the open chat and blocked its Send button; opening the chat now closes it (the Design preview still shows both).

### Walkthrough update (2026-11-30)

- [x] `see-work` (now "See Vaibhav's projects", version 2) tours both projects on the portfolio: See my work → Journey Agent and its "Try a walkthrough" button → AI Studio → Open project. Replayed against the updated portfolio built locally: all 5 steps found by their main selector. Production keeps its stored copy until it is replaced (folder files only seed missing walkthroughs).

### Slice 16: login and workspaces (plan Phase 1, 5.1, decision #9)

- [x] Better Auth 1.7.27, self-hosted (`apps/server/src/auth.ts`): email + password (10+ characters) and "Continue with Google" when its keys are set. Users, sessions and accounts in Neon (`005_auth.sql`, Better Auth's own schema generated for this version); memory without a database. Telemetry off. Login rate limit on (3 tries per 10 s per IP), keyed on the address the server trusts.
- [x] Workspaces: one per user, made at sign-up (plan 6). Every `/admin/v1` route checks the agent's `workspace_id`; other workspaces' agents look missing, their ids can't be reused, and their sandbox can't be reached or replaced.
- [x] Writes with a foreign `Origin` are refused (cookie sessions); Google can't take over a password account with the same email (Better Auth's default: linking needs a verified email, and ours never are).
- [x] `ADMIN_TOKEN` no longer opens the dashboard: a signed-in user pastes it once to claim agents made before login.
- [x] Dashboard: sign-in / create account page, Google button when offered, account and Sign out in the rail, claim banner.
- [x] Tests: sessions, workspace isolation on every admin route type, claim, foreign origin, sandbox across workspaces, login rate limit (unit); workspace store on memory and on a throwaway Neon branch, plus a real sign-up/sign-in through Better Auth on Postgres (since deleted); sign-up → empty workspace → sign out → wrong password → sign in (e2e). Totals: 39 unit (+4 with a database), 23 e2e.
- [ ] Not done: email verification and password reset (need an email provider), invites and more than one person per workspace, roles, audit log (plan 5.2), account deletion.

### Slice 15: more design options

- [x] Chat title and subtitle in the header; waiting messages shown in turn next to animated dots until the reply starts (dots only when empty; no animation with reduced motion).
- [x] "Energy orb" chat button (asked for like a Rasengan): a glowing ball in the accent colour with two counter-rotating swirls and a pulsing core, CSS only; still for visitors who prefer reduced motion.
- [x] Tests: validation (unit), preview shows subtitle and waiting messages (e2e). Totals: 37 unit (+3 with a database), 22 e2e. Widget 20.7 → 25.1 KB.

### Slice 17: knowledge base (plan Phase 6, 5.6; built like RAG-Assistant)

- [x] **Knowledge** tab per agent: add pasted text/Markdown, a PDF/TXT/Markdown file (5 MB, `unpdf` 2.2.1) or one web page (fetched once, public addresses only); list with passages and date; delete with a confirm.
- [x] Pipeline (`apps/server/src/knowledge.ts`): paragraph-aware chunks of about 1,000 characters with 150 overlap (RAG-Assistant's "semantic" strategy), embedded through the LLM provider's `/embeddings` (`EMBEDDING_MODEL`, `packages/llm/src/embed.ts`). Stored in Neon with pgvector (`006_knowledge.sql`), memory without a database.
- [x] Every visitor and test-chat question: embed it, hybrid search (pgvector cosine + Postgres full-text, reciprocal rank fusion, k = 60), best 5 passages into the prompt as data. Replies cite [n]; cited sources reach the widget and test chat as a `sources` event ("Sources: …", web pages as links). Embedding tokens count toward the daily budget; a failed search never stops the reply.
- [x] Limits: 300,000 characters per source, 2,000 passages per agent, 10 adds a minute per workspace. Owner-only on every route.
- [x] Tests: chunking, PDF/HTML text, private addresses refused, rank fusion and citations (unit); add/list/search/cite/delete, other workspace 404, off without `EMBEDDING_MODEL` (server); hybrid search on memory and on Postgres with pgvector on a throwaway Neon branch (since deleted); dashboard add text + file → test chat cites it → delete, widget sources line (e2e). Totals: 45 unit (+5 with a database), 25 e2e. Widget 27.1 KB.
- [ ] Not done: re-crawling pages or whole sites, scanned PDFs (OCR), DOCX, a `search_knowledge` tool the model calls itself (retrieval runs on every question instead), reranking, using embeddings for walkthrough matching (still keywords), Monitor showing which passages were used.

### Design update: more chat buttons (2026-11-30, asked for with orb and chatbot-icon references)

- [x] Chat button designs: chat bubble (was a "?"), typing bubble (dots bounce), robot face (eyes blink, antenna glows), button with text, and four orbs: energy (accent colour), fire, lightning, nebula (own colours). CSS only, drawn in the widget's shadow DOM.
- [x] New `launcher_motion`: still, float, pulse, wiggle, on top of each design's own animation. Everything stops for visitors who prefer reduced motion.
- [x] Fixed: the round buttons now share one size (56 px, orbs 58 px) with centred content, the text button keeps one line, and the dashboard picker uses equal tiles with a swatch each instead of a switch whose buttons grew with their labels.
- [x] Tests: validation of both settings (unit); picker → preview shows the lightning orb wiggling and the robot (e2e). Totals: 46 unit (+5 with a database), 25 e2e. Widget 27.1 → 30.4 KB.

### Voice, option A: browser speech (2026-11-30, not in the plan; asked for, option B later)

- [x] New `conversation.voice` (default off, validated by `parseAgent()`), a checkbox on the Conversation tab, sent with `/config`.
- [x] Widget: a mic button next to Send where the browser has speech recognition (Chrome, Edge, Safari; hidden in Firefox). Words fill the box as they are heard and are sent when the visitor stops; a blocked mic gets a message in the chat. A speaker toggle in the header reads replies aloud with `speechSynthesis` (all browsers), citation marks left out. Off until the visitor turns it on or speaks a question; remembered for the tab; speech stops when the chat closes or the mic starts. Text still goes in only through `textContent` / `value`; walkthroughs still start only on a click.
- [x] Tests: setting reaches `/config`, a non-boolean is refused (unit); faked recognition and speech: spoken question sent, reply read once, nothing read after the toggle goes off, no buttons when voice is off (e2e). Totals: 46 unit (+5 with a database), 26 e2e. Widget 30.4 → 33.3 KB.
- [x] Author's mark (asked for 2026-11-30): "made by vaibhav0509" in the chat window's bottom corner, transparent until selected and hidden from screen readers, plus a `/*! … */` banner at the top of `widget.js` that minifiers keep. Proves a copy came from here; it doesn't report anything by itself.
- [ ] Option B (later): natural voices and every browser through the provider's `/audio/transcriptions` and `/audio/speech` (OpenRouter has both); needs a public audio endpoint with its own origin check, rate limit and size limit, and counts toward the token budget.

### Brevo staging agent and start-page redirect (2026-12-11)

- [x] Agent `brevo` (`apps/server/agents/brevo`), allowed on `app-staging.51b.dev` and the PoC preview host. Journeys `import-contacts`, `create-campaign`, `setup-sender-domain` all start at the home page and go through the left menu. Selectors read from the live staging pages; not yet replayed.
- [x] Widget: a journey started on another page first goes to its `start_url` (same origin only, once, no loop), then plays from step 1. The visitor has already clicked Show me. Playwright test in `e2e/walkthrough.spec.ts`.
- [x] Seeding (`store.ts`, both stores): a journey file with a higher `version` than the stored one replaces it at startup, so a deploy can ship a fixed walkthrough. Same or lower version and agent settings are never touched. Memory store tested; the Postgres SQL is not tested yet (needs `TEST_DATABASE_URL` on a throwaway branch).
- [x] Widget, matched to the Karumi agent on app-staging.51b.dev: one step per "Do it for me", stray clicks ignored, Stop leaves a Paused card that resumes. Playwright tests updated.
- [x] Chat checklist is now journey cards (title, description from the walkthrough, ✓ when done, progress bar, "n of N done"). A click on a card starts that walkthrough straight away, in guide mode (changed 2026-12-11; it used to show the offer first). The dashboard preview shows a note instead of a sample walkthrough. `brevo` agent has its three walkthroughs as the checklist (applies on a fresh seed; the Railway store keeps its own settings, set it in the dashboard Conversation tab).
- [x] A walkthrough started on another page first clicks the journey's `start_click` (the Brevo journeys use the sidebar Home, `#brevo_home`), then plays from step 1; if that item isn't found, it loads the start page's path instead (same origin only, whatever host `start_url` names). New optional `start_click` in the journey format; the dashboard editor has no field for it yet (it is kept when other fields are edited, but set it in the file). Brevo journeys are version 4.
- [x] Getting back on track (no model; not a plan item, asked for 2026-12-15, follows plan 5.3 Navigation and Consent): when a step's element isn't found, `resync()` in `player.ts` looks for the nearest other step (later ones first) whose page is this one and whose element is here now, and `ui.offTrack()` offers "Continue from here". Playing it is the visitor's click, in guide mode. Wildcard (`*`) pages never count. If nothing matches, it ends as before. Playwright test added (31 pass).
  - Shortcut: a visitor who left every page of the journey gets no offer (the walkthrough ends). Ideas not built, each needs a plan decision first: an AI "where am I" fallback that only suggests a step, and voice (see AGENTS.md "Recovery and voice").
- [x] The chat can answer questions about a walkthrough's steps (asked for 2026-12-15): `systemPrompt()` adds each candidate journey's step narrations (first 15 steps, 200 characters each) as data after the platform rules, and a platform rule says to answer step questions only from them. Unit test in `server.test.ts`. Shortcut: long journeys show only their first steps.
- [x] Step narration is read aloud with the browser voice, only while the visitor has "Read replies aloud" on (`onNarrate` in `player.ts`, `Chat.narrate`); it stops when the step ends. Shortcut: a page load can drop the browser's permission to speak until the next click, so a step right after a navigation may stay silent. Playwright test in `conversation.spec.ts`.
- [x] Sandbox lag, first round (not measured on Railway yet): the dashboard shows "n ms" from your last click or key to the new picture; fast typing goes as one `type` request (still with key events, 64 characters at most, no line breaks); a click marker shows at once; the event stream skips frames while the connection is backed up instead of queueing them; frame quality 70 to 55. Unit test for `parseInput`. Next if still slow: check the Railway region, then one WebSocket (`ws`), then a Steel Browser or Neko spike (needs UDP or a TURN relay).
- [x] The step bubble now follows what the visitor chose at the start (asked for 2026-12-15): after Show me only **Stop** (plus Next on highlight, hover and go-to steps, which have nothing to click or type, so the visitor isn't stuck); after Do it for me, **Do it for me** and **Stop** on every step, one step per press. The choice (`assist`) is saved with the progress and survives page loads. Changed behaviour: a Show me visitor can no longer switch to Do it for me in the middle; they start again from the offer. e2e tests updated.
- [x] Server voice (asked for 2026-12-15; AGENTS.md Voice and LLM rules rewritten first): with `VOICE_STT_MODEL` and `VOICE_TTS_MODEL` in `.env` (free OpenRouter: `fish-audio/transcribe-2-pro:free`, `heygen/heygen-voice-1-turbo:free`, optional `VOICE_TTS_VOICE`), agents with voice on record the visitor's speech in the widget (click to start; a pause or a second click ends it, 20 s at most), post it to `POST /v1/voice/transcribe`, send the text like a typed question, and play the reply from `POST /v1/voice/speak` (also the spoken step narration). `speech.ts` in `packages/llm`; `/config` sends `server_voice`; if the server voice fails the widget uses the browser's voice. Same guards as chat: session token and origin, per-IP and per-chat limits, 1 MB audio and 800 character limits, the agent's daily cap (shortcut: 1 unit per KB or 4 characters, not real prices), 404 when voice is off, no transcripts in logs, provider errors hidden. Unit tests with a fake provider, e2e with the microphone and endpoints stubbed. `npm run voice:check` is the manual round trip against the real models. Widget 37.3 to 40.2 KB.
  - Shortcuts: the silence detector uses a fixed loudness threshold (a noisy room needs the second click); the dashboard preview still uses browser speech; free models are rate limited and their data-use terms are not checked; a spoken reply can still be refused by the browser's autoplay rule (it then falls back to the browser voice).
- [x] Do it for me runs the whole walkthrough by itself (changed 2026-12-15; before it did one step per press, which was added 2026-12-11 to match the Karumi agent): a fixed pause of 0.5 s on each item before it clicks (`DRIVE_PAUSE_MS`), across page loads, back to guide when the visitor presses a key or the mouse on the page or Stop, waits at steps only the visitor can do, then carries on. AGENTS.md invariant 2 rewritten to match plan 5.3 ("for that journey only"). Shortcut: the pause isn't tied to reading or speaking the narration. e2e tests: runs by itself to the destructive step; visitor takes over and hands it back.
- [x] Show me bubble now has **Stop** and **Next** on every step (changed 2026-12-15; it showed only Stop for a day): the visitor clicks the item or presses Next. Next only advances the walkthrough and never clicks for the visitor, so pressing it on a click step that opens a page leaves the next step unfound (the walkthrough says so, or offers "Continue from here"). Do it for me is unchanged: only Stop while it drives, Do it for me and Stop after the visitor takes over. e2e tests updated and one added.
- [x] Next removed from Do it for me (2026-12-15): it is Show me only. Next also felt hung: after it the old bubble stayed up while the widget silently looked for the next item (up to the step's 8 s timeout). Now a "Looking for it on this page…" card with Stop replaces it after 0.25 s (`ui.looking`). A Do it for me bubble has only Stop while driving, Do it for me and Stop after the visitor takes over, and only Stop at a step only the visitor can do. Edge: a step only the visitor can do that has nothing to click or type (a destructive highlight, hover or go-to) has no way forward except Stop; none of the demo or Brevo journeys has one.
- Not done: a live speech-to-speech model (option C); it needs an exception to the LLM rule and a plan decision.
- Not done: `create-campaign` stops at the Email card (the next page may create a draft); the Railway store keeps its own `allowed_domains` (file edits don't overwrite it, use the dashboard).

## Demo on vaibhav0509.com: what's left

1. **Record your own walkthroughs** with `npm run record` (needs you at the keyboard; I can't drive the headed browser for you).
2. **Go live (step 3):** deploy on Railway (README "Deploy"), one replica, then add the script tag to the site. Consider a paid or fallback model for rate limits.
3. **On the site's side (optional):** add `data-testid` to the elements walkthroughs use, so they survive redesigns.

## Next

Recommended order:

1. **Phase 1 foundations:** Postgres + migrations, login + workspaces, environments, error tracking. Moves sessions, counters, agents and journeys out of memory and files. Decide plan section 8 #5 (database) and #9 (auth) first.
2. **Rest of Phase 3:** step telemetry endpoint (`/events`), cost per message (needs model prices), allowed model list per agent, eval runner (question → expected journey) as the publish gate.
3. **Rest of Phase 4:** start the recorder from the dashboard with a short-lived token (today it is a CLI), masked step screenshots, scheduled replays with alerts (plan 5.8).
4. **Phase 5 dashboard:** agents, `system.md` editor, journeys editor, draft/publish/rollback with eval and replay gate, kill switch, limits, embed snippet, test chat.
5. **Rest of Phase 6** (embeddings for walkthrough matching too, re-crawl, citations in Monitor), **Phase 7 launch readiness**, then remote sandbox and Brevo.

## Left out on purpose

| Item | Why | Comes with |
| --- | --- | --- |
| `identify()`, `show()` host API | Nothing uses visitor identity yet | When personalisation is needed |
| Telemetry for walkthroughs started without a chat (host page `startJourney()`) | Progress is attached to a chat session; there is none then | When the host API is used |
| Per-agent model choice, quick-reply buttons (Karumi screens) | Model choice waits for the paid model | Phase 3 |
| `allowed_domains` for Go to URL in the widget | Widget config only carries `enabled` and `name` today | With telemetry / Phase 5 |
| Versioned journey URLs (`/versions/{v}`) | Files have one version; the widget already pins the version it started with | Phase 1 database |
| Draft vs published, rollback, audit log | Needs the database and dashboard | Phases 1 and 5 |
| Signed tokens | Tokens are random and checked against server memory, which is as safe; signing matters once there are several instances | Phase 1 / several instances |
| Fingerprint matching | Selectors + fallbacks cover the sites so far; fingerprints matter once a UI changes under a published journey | When replays start failing |
| Step screenshots (masked) | Nobody views them until the dashboard's journey editor exists | Phase 5 |
| Recording drags, hovers-only, iframes | Not needed on the demo sites; the widget can only point at drags anyway | When a journey needs them |
| Versioned widget URLs + SRI | No CDN yet | Phase 5/7 |
| Step `condition` field (plan 6) | Its meaning for `if_not_visible` is unclear; `on_fail: continue` covers optional steps | Decide with the recorder |
| E2E test for the kill switch in the browser | Covered by server tests; the browser side is a single early return | If it regresses |

## Known shortcuts in code

`grep -rn "shortcut:" packages apps scripts` lists them. Today:

- `server/server.ts`: per-minute rate-limit windows in memory, per instance; move to the store before running more than one replica.
- `server/store.ts`: chats are kept 30 days for Monitor and deleted when a new chat starts; make retention a setting (plan 10) and move deletion to a scheduled job if traffic grows.
- `server/server.ts`: Monitor lists the newest 100 chats, no paging or filters.
- `server/server.ts`: dashboard saves go live at once (no draft/publish) and the last save wins if two tabs edit the same thing.
- `server/auth.ts`: no email provider, so addresses aren't verified and there's no password reset; login rate limits in memory, per instance.
- `server/server.ts`: one sandbox browser for the whole server; while one workspace records, others get "in use".
- `server/store.ts`: step screenshots are base64 JPEGs in Postgres (about 100 KB each); move to object storage if walkthroughs get many steps.
- `server/sandbox.ts`: the sandbox browser runs inside the API process, which holds the LLM key, database URL and admin token; move it to its own service with no secrets before anyone but the owner records. DNS is checked by us, then resolved again by Chromium (DNS rebinding window). No file uploads, drags, or multi-key shortcuts; pop-ups are closed.
- `server/main.ts`: agent folders only seed new agents and walkthroughs; `npm run replay -- --publish` writes a file, which reaches a database-backed server only for a new walkthrough id.
- `server/chat.ts`: keyword candidate matching; history = last 10 turns, no summary.
- `server/server.ts`: one small query per message checks whether the agent has knowledge before embedding the question; cache it if latency shows it.
- `migrations/006_knowledge.sql`: the vector column has no fixed size, so no ANN index; search scans one agent's chunks (2,000 max).
- `server/knowledge.ts`: web pages by tag stripping (menus and footers come along); the address is checked, then fetch resolves it again (DNS rebinding window, as in the sandbox).
- `widget/chat.ts`: the chat token survives page loads in the tab, but the messages don't; the panel starts empty after a page load.
- `widget/player.ts`: resume timeout fixed at 30 min; Go to URL same origin only.
- `widget/finder.ts`: implicit ARIA roles for native elements only; no fingerprint matching.
- `widget/index.ts`: mobile width fixed at 640 px; errors logged to the console only.
- `llm/client.ts`: sends `max_tokens`; some providers want `max_completion_tokens`.

## Open decisions

- Production model: the free OpenRouter model is fine for development; free models usually have tight rate limits, so choose a paid one before launch.
- Plan section 8: #1 dashboard component library, #9 auth, #11 observability tools. (#3 backend: TypeScript on `node:http` so far; #6 LLM interface: OpenAI-compatible.)
- All values the plan marks "to set": the limits in `agent.json`, size budget, retention, eval threshold, mobile width, replay frequency.
- Widget look, conversation settings, capabilities and Monitor (Slices 12 to 15) came from the Karumi screens, not the plan; add them to the plan.
- Chat retention: 30 days is a placeholder.
- Who may sign up: anyone today. Consider an allow-list or invites before sharing the URL, since every account can spend our LLM budget through test chat and its own agents.
