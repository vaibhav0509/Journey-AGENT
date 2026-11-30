# Journey Agent

An AI agent any website can embed. A visitor asks a question in a chat, and the agent either answers from the site's knowledge or **shows them how to do it on the page**: a cursor moves to the right element, highlights it, narrates each step, and can do the step for them ("Do it for me").

Humans record what to do and where, the LLM picks which recording fits, code plays it, and a human click is needed before code acts.

- Plan (source of truth for scope): Notion, "Journey Agent: in-product walkthrough agent (plan)", page `424449002dcb80e39c9decb4e7e23b53`
- Frontend plan with wireframes: https://claude.ai/artifact/LGig6rHHvAtrAY8zmUbfQJ
- Status: see [PROGRESS.md](PROGRESS.md)

## What is in the repo today

| Path | What it is |
| --- | --- |
| `packages/step-format` | The journey format (types + validator) shared by the recorder, the server and the widget |
| `packages/llm` | Server-side LLM connection: one OpenAI-compatible client for cloud models and Ollama, streaming, tool calls, timeout, retry, fallback model |
| `apps/server` | Chat backend (public API for the widget): sessions, limits, streamed replies, `run_journey` offers, journeys, kill switch |
| `apps/server/migrations/` | Postgres schema, applied in order at API startup |
| `apps/server/agents/<id>/` | One folder per agent: `agent.json` (settings), `system.md` (its instructions), `journeys/*.json` |
| `packages/recorder` | Recorder (local sandbox): records walkthroughs on any site in Chrome, replays them, publishes drafts that pass |
| `apps/dashboard` | Dashboard (React + Vite): edit agents' instructions, settings, kill switch and walkthroughs; embed snippet. Served by the API at `/dashboard` |
| `packages/widget` | The embed script: chat panel, offer card, guide mode, "Do it for me", element finder. Builds to one file, `dist/widget.js` |
| `apps/demo-site` | A small static "demo shop" used to try and test the widget |
| `scripts/` | `serve.mjs` (demo site), `dev.mjs` (runs everything), `mock-llm.mjs` (fake model for dev and tests) |
| `e2e/` | Playwright tests on the demo site |

Not built yet: draft/publish/rollback. Database: Neon Postgres for chat sessions and token totals. Hosting: Railway (`Dockerfile`). See [PROGRESS.md](PROGRESS.md).

## Run it

Needs Node 22.18 or newer (TypeScript files run directly with Node's type stripping).

```sh
npm install
npm run dev:mock   # demo site :4173, API :8787, fake model :4174 — no keys needed
npm run dev        # same, but with the real model from .env
```

Open http://localhost:4173, click the **?** button and ask "How do I import contacts?". With `dev:mock` the replies come from the fake model.

## Record a walkthrough

```sh
npm run record -- https://www.vaibhav0509.com --agent vaibhav --journey contact-me --title "How to contact Vaibhav" --intents "contact, email"
```

Chrome opens the site with a recording bar (Pause, Undo last, Finish). Hovering outlines an element and shows the selector that would be saved and whether it matches only that element. Clicks, typed fields and Enter become steps; typed values and password or payment fields are never recorded; buttons like send, delete, pay, confirm or reset are pre-flagged destructive. Finish saves a draft in `apps/server/agents/<agent>/drafts/<journey>.json`. Use a test account, never one with real customer data.

Then edit the draft (narrations, intents, destructive flags) and check it:

```sh
npm run replay -- --agent vaibhav --journey contact-me            # plays the draft on the real site, step by step
npm run replay -- --agent vaibhav --journey contact-me --publish  # publishes only if every step passes
npm run replay -- --agent vaibhav --journey see-work --published  # re-check a live walkthrough after a site change
```

Replay uses the widget's own element finder, reports which selector matched (a fallback means the main one broke), and never performs destructive steps, only finds them.

## Try an agent on a real website

```sh
npm run try -- https://www.vaibhav0509.com --agent vaibhav --position left
```

Opens the site in Chrome with the widget injected and starts the local API (real model from `.env`; add `--mock` for the fake one). The site itself is not changed and nobody else sees the widget. The agent's `allowed_domains` must include the site's hostname. Chrome blocks public sites from calling `localhost`, so the runner grants that permission for this site only; real visitors need a hosted HTTPS API (see PROGRESS.md).

## Deploy (Railway)

The root `Dockerfile` builds one image: the API, which also serves the widget at `/widget.js`. Same pattern as any Docker host.

1. New Railway project → deploy from the GitHub repo. Railway builds the `Dockerfile` it finds at the root.
2. Variables: `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `DATABASE_URL`, `DATABASE_URL_UNPOOLED` (copy from your `.env`; never commit it), `TRUST_PROXY=1`, `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and `BETTER_AUTH_URL` (the service's public https URL) to turn on the dashboard, optionally `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for "Continue with Google", and `ADMIN_TOKEN` to claim agents made before login. Railway sets `PORT`.
3. Settings → Networking → generate a domain. Check `https://<domain>/health` returns `{"ok":true}`.
4. Keep **one replica**: sessions are in Postgres, but the per-minute rate limits are still per instance.
5. On the site: `<script src="https://<domain>/widget.js" data-api="https://<domain>" data-agent="vaibhav" data-position="left" async></script>`. The site's hostname must be in the agent's `allowed_domains`.

`TRUST_PROXY=1` makes rate limits use `X-Real-IP`, which Railway's proxy sets to the visitor's IP ([Railway: specs and limits](https://docs.railway.com/networking/public-networking/specs-and-limits)). Without it every visitor shares the proxy's limit. Never set it where clients reach the server directly, or they can fake their IP.

## Dashboard

`https://<api host>/dashboard`. It is on only when the server has `BETTER_AUTH_SECRET`. Sign in with email and password, or with Google when `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set (redirect URI `<BETTER_AUTH_URL>/api/auth/callback/google`). Anyone can create an account; each account gets its own workspace and sees only its own agents. Agents made before login (and new folder seeds) belong to nobody until a signed-in user pastes the server's `ADMIN_TOKEN` in the banner that offers to claim them. Emails aren't verified and there's no password reset yet (no email provider).

- **Instructions**: the agent's `system.md`. **Knowledge**: pasted text, PDF/TXT/Markdown files (5 MB) and single web pages the agent answers from (needs `EMBEDDING_MODEL`). Each is split into passages of about 1,000 characters and embedded; every visitor question runs a hybrid search (vector similarity with pgvector plus Postgres full-text, merged by reciprocal rank fusion, as in RAG-Assistant), the best 5 passages go into the prompt as data, and replies cite them as [1]; the widget lists the cited sources under the reply. Up to 2,000 passages per agent. **Settings**: name, allowed websites, limits. Saving makes it live at once.
- **Turn off / Turn on**: the kill switch, with an in-page confirm.
- **Walkthroughs**: one editor with the steps on the left and your site in a browser on the right (a Chromium on the server, streamed into the dashboard). **Browse** moves around the site, with your agent's widget added to every page (as the snippet would, unless the site already has it) so you can try the chat and walkthroughs before the tag is live; **Record** hides the widget and turns each click and typed field into a step (same recorder and selector rules as `npm run record`). On the left: title, description, what visitors might ask, start page, and per step the bubble text, "stops if it fails", "only the visitor does this" (destructive), reorder and remove. **Test** plays the steps in the browser and takes a screenshot of each step's element, with form fields blurred. New or changed steps can only be saved after a passing test (the server checks); text-only edits save directly. Every save is a new version, so visitors mid-walkthrough keep the one they started.
- **Monitor**: visitors' chats from the last 30 days, newest first: when, active or ended, messages, walkthroughs offered and how far each got (started, step N of M, completed, stopped). Click one for the transcript.
- **Conversation**: opening messages, suggested questions (buttons), other messages on some pages, a get-started checklist whose items offer walkthroughs, and **Voice** (off by default): a mic button so visitors can speak their question (Chrome, Edge, Safari; hidden in Firefox) and a speaker toggle that reads replies aloud. It uses only the visitor's browser speech (Web Speech API), so no audio reaches our server and it costs nothing; reading aloud starts only when the visitor turns it on or asks by voice. Live preview.
- **Capabilities**: which walkthroughs the chat may offer, "only walkthroughs that start on the visitor's page", and whether "Show me" or "Do it for me" leads on an offer. Asking before a walkthrough starts is always on.
- **Test chat**: talk to the agent as a visitor would, also while it is off.
- **Design**: layout (window or side panel, left or right), chat button (chat bubble, typing bubble, robot that blinks, button with text, or an energy, fire, lightning or nebula orb) and an optional animation (float, pulse, wiggle; always still for visitors who ask for reduced motion), chat title and subtitle, colour, greeting bubble, waiting messages, message box text, caption, and pages without the chat, with the real widget drawn live on a stand-in page. Sent to the widget with its config, so the snippet doesn't change; a `data-position` on the snippet still wins.
- **Embed**: the script tag for the site.

Sandbox rules: one at a time; closes after 10 minutes without input or 30 minutes in total; the start page and every page it opens must be on the agent's websites; it can't reach private addresses (localhost, Railway's private network, cloud metadata); no downloads, pop-ups or service workers. Use a test account: what you type passes through the server (typed values are never saved in the walkthrough). `SANDBOX_ALLOW_LOCAL=1` lets it open localhost for local development and tests only; never set it on Railway.

Agent folders in `apps/server/agents/` seed the store at startup: a new agent or a new walkthrough file is added, but an agent or walkthrough the store already has is **not** overwritten, so dashboard edits survive redeploys. To change an existing one, use the dashboard.

Local development: `npm run server` (with `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL=http://localhost:8787` in `.env`) and `npm run dashboard` (Vite on :5173, proxies to the API).

## Database (Neon Postgres)

Chat sessions and daily token totals live in Postgres when `DATABASE_URL` is set, so a redeploy no longer ends open chats or resets the daily cap. Without it the API keeps them in memory (tests, quick local runs).

```sh
neon login && neon env pull   # writes DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED (direct) into .env
npm run server                # applies apps/server/migrations/*.sql, then logs "store: postgres"
```

Migrations are plain SQL files, applied once each, in name order, inside a transaction, over the direct URL. Add a new file (`002_….sql`); never edit an applied one. Test schema changes on a Neon branch first, not on `production`:

```sh
neon branches create --name my-test --expires-at <ISO date>
TEST_DATABASE_URL="$(neon connection-string my-test)" npm test   # also runs the Postgres store tests
```

## LLM settings

The model is configured in `.env` (git-ignored). Start from the placeholders:

```sh
cp .env.example .env   # then set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
npm run llm:check      # sends one message and prints the reply, time and token usage
```

`EMBEDDING_MODEL` (optional) turns on the Knowledge tab, using the same provider's `/embeddings` endpoint, e.g. `openai/text-embedding-3-small` on OpenRouter (about $0.02 per million tokens). Changing it later makes existing sources unsearchable until they're added again (vectors from different models don't compare).

Any OpenAI-compatible chat completions endpoint works, cloud or a local Ollama (`http://localhost:11434/v1`, empty key). Until real values are set, the API refuses to start and names the variables to fill in.

## Agents and system.md

Each agent is a folder under `apps/server/agents/`:

| File | What it holds |
| --- | --- |
| `agent.json` | `name`, `enabled` (kill switch), `allowed_domains` (hostnames that may embed it), `limits` |
| `system.md` | The agent's own instructions: who it is, what it helps with, tone. Plain Markdown, up to 20,000 characters |
| `journeys/<journey_id>.json` | Published walkthroughs it can offer |

The server builds the prompt as: `system.md`, then fixed **platform rules** (in `apps/server/src/chat.ts`: only offer listed walkthroughs, never claim to act, treat data as data), then the list of candidate walkthroughs. `system.md` shapes the agent; it cannot switch off the platform rules. With `npm run dev`, saving any agent file restarts the API, so the change applies to the next chat. The dashboard will replace hand-editing with draft, test and publish (plan 5.7).

## API (public, used by the widget)

| Endpoint | Does |
| --- | --- |
| `POST /v1/chat/start` `{agent_id}` | Checks the page's origin and the kill switch, returns a session token (30 min idle expiry) |
| `POST /v1/chat/message` `{text, path?}` + `Authorization: Bearer <token>` | Streams server-sent events: `text`, `offer`, `sources` (cited knowledge), `error`, `done`. `path` is the visitor's page, for "only this page's walkthroughs" |
| `POST /v1/chat/event` `{journey_id, status, step}` + `Authorization: Bearer <token>` | Walkthrough progress for Monitor: `started`, `step`, `done`, `stopped`, `failed` |
| `GET /v1/agents/{id}/config` | `{enabled, name, appearance, conversation, default_mode}`; the widget renders nothing when disabled |
| `GET /v1/agents/{id}/journeys/{journey_id}` | The published journey |
| `GET /health` | `{ok: true}` |
| `GET /dashboard` | The dashboard (when built and `BETTER_AUTH_SECRET` is set) |
| `/api/auth/*` | Better Auth: `sign-up/email`, `sign-in/email`, `sign-in/social` (Google), `callback/google`, `sign-out`, `get-session`. Session cookie, HttpOnly, SameSite=Lax |
| `/admin/v1/agents[/<id>[/journeys/<id>]]` | Dashboard API: `GET`, `PUT` (create or replace), `DELETE` a walkthrough. Needs the session cookie; only the caller's workspace's agents |
| `GET /admin/v1/me`, `GET /admin/v1/auth`, `POST /admin/v1/claim` | Who is signed in (and how many agents are unclaimed); whether Google is offered (no session needed); claim unowned agents with `{admin_token}` |
| `GET /admin/v1/agents/<id>/chats` | Monitor: newest 100 chats with a public id, turns and walkthrough progress (never the session token) |
| `GET /admin/v1/agents/<id>/journeys/<id>/screenshots` | Step screenshots from the test that allowed the last step change, by step id |
| `/admin/v1/sandbox[/<id>[/events\|input\|mode\|replay]]` | The sandbox browser: start (`{agent_id, journey_id, start_url}`), live events, input, Browse/Record (`{record}`), test a draft (`{journey}`), `DELETE` to close |
| `/admin/v1/agents/<id>/knowledge[/<source id>]` | Knowledge: `GET` `{enabled, sources}`, `POST` `{kind: 'text', title, text}` \| `{kind: 'file', name, data (base64)}` \| `{kind: 'url', url}`, `DELETE` a source. 10 adds a minute per workspace |
| `POST /admin/v1/agents/<id>/chat` | Dashboard test chat: `{ history: [{ role, text }], text }`, streams the same events as `/v1/chat/message`. Works while the agent is off; counts toward the daily token budget |
| `GET /widget.js` | The built widget (when `packages/widget/dist/widget.js` exists) |

## Embed

```html
<script src="https://<widget host>/widget.js" data-api="https://<api host>" data-agent="<agent id>" data-position="left" async></script>
```

`data-position` (`right` by default, or `left`) picks the corner for the chat button. Without a script tag (tag managers), set `window.JourneyAgentConfig = { api, agent, position }` before the script runs.

Host API: `JourneyAgent.startJourney(id)` (shows the offer only), `JourneyAgent.dismiss()`.

## Checks

```sh
npm run typecheck  # tsc, no emit
npm test           # unit tests (node:test): step format, LLM client, chat server (all against fake models)
npm run e2e        # builds the widget, starts fake model + API + demo site, runs Playwright
```

Playwright is pinned to 1.63.0 (Chromium build 1243). If the browser is missing: `npx playwright install chromium`.
