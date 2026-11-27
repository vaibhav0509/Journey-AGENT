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
| `apps/server/agents/<id>/` | One folder per agent: `agent.json` (settings), `system.md` (its instructions), `journeys/*.json` |
| `packages/widget` | The embed script: chat panel, offer card, guide mode, "Do it for me", element finder. Builds to one file, `dist/widget.js` |
| `apps/demo-site` | A small static "demo shop" used to try and test the widget |
| `scripts/` | `serve.mjs` (demo site), `dev.mjs` (runs everything), `mock-llm.mjs` (fake model for dev and tests) |
| `e2e/` | Playwright tests on the demo site |

Not built yet: database, dashboard, recorder, knowledge. See [PROGRESS.md](PROGRESS.md).

## Run it

Needs Node 22.18 or newer (TypeScript files run directly with Node's type stripping).

```sh
npm install
npm run dev:mock   # demo site :4173, API :8787, fake model :4174 — no keys needed
npm run dev        # same, but with the real model from .env
```

Open http://localhost:4173, click the **?** button and ask "How do I import contacts?". With `dev:mock` the replies come from the fake model.

## LLM settings

The model is configured in `.env` (git-ignored). Start from the placeholders:

```sh
cp .env.example .env   # then set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
npm run llm:check      # sends one message and prints the reply, time and token usage
```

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
| `POST /v1/chat/message` `{text}` + `Authorization: Bearer <token>` | Streams server-sent events: `text`, `offer`, `error`, `done` |
| `GET /v1/agents/{id}/config` | `{enabled, name}`; the widget renders nothing when disabled |
| `GET /v1/agents/{id}/journeys/{journey_id}` | The published journey |
| `GET /health` | `{ok: true}` |

## Embed

```html
<script src="https://<widget host>/widget.js" data-api="https://<api host>" data-agent="<agent id>" async></script>
```

Host API: `JourneyAgent.startJourney(id)` (shows the offer only), `JourneyAgent.dismiss()`.

## Checks

```sh
npm run typecheck  # tsc, no emit
npm test           # unit tests (node:test): step format, LLM client, chat server (all against fake models)
npm run e2e        # builds the widget, starts fake model + API + demo site, runs Playwright
```

Playwright is pinned to 1.63.0 (Chromium build 1243). If the browser is missing: `npx playwright install chromium`.
