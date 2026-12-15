import { parseJourney } from '@journey-agent/step-format';
import { Chat, hiddenOn, markDone, track, type Conversation, type Look } from './chat.ts';
import { loadProgress, onNarrate, onProgress, play, stop } from './player.ts';
import { Ui } from './ui.ts';

export interface JourneyAgentApi {
  startJourney(id: string): void;
  dismiss(): void;
}

export interface JourneyAgentConfig {
  api: string;
  agent: string;
  /** Corner for the chat button; "left" when the site already uses the bottom-right corner. Overrides the dashboard setting. */
  position?: 'left' | 'right';
  /** Set only by the dashboard's preview page. */
  preview?: string;
}

declare global {
  interface Window {
    JourneyAgent?: JourneyAgentApi;
    /** Settings for when the script is injected without a tag (tag managers, our try-out runner). */
    JourneyAgentConfig?: Partial<JourneyAgentConfig>;
  }
}

// <script src=".../widget.js" data-api="https://api.example" data-agent="<agent id>" data-position="left" async>
const script = document.currentScript as HTMLScriptElement | null;
const settings = { ...window.JourneyAgentConfig, ...script?.dataset };
const api = (settings.api ?? '').replace(/\/+$/, '');
const agent = settings.agent ?? '';
const MOBILE_MAX_PX = 640; // shortcut: plan leaves the mobile width "to set"

let ui: Ui | null = null;
let enabled = false;
let position: 'left' | 'right' = settings.position === 'left' ? 'left' : 'right';
const getUi = () => (ui ??= new Ui(position));

/** apps/server/src/agents.ts Appearance, as /config sends it. */
interface Appearance extends Look {
  color: string;
  layout: 'popover' | 'panel';
  position: 'left' | 'right';
  hidden_pages: string[];
}

/** Builds the chat with the author's look. The snippet's data-position wins over the setting. */
function mount(name: string, look: Appearance, chat: Omit<ConstructorParameters<typeof Chat>[1], 'title' | 'look'>) {
  if (!settings.position) position = look.position === 'left' ? 'left' : 'right';
  const u = getUi();
  u.look(look.color, look.layout);
  return new Chat(u, { ...chat, title: name, look });
}

// shortcut: errors go to the console until the backend has an endpoint for them (plan 5.3 "never break the host page")
function report(error: unknown) {
  console.warn('[journey-agent]', error);
  ui?.clear();
}

/** Every entry point runs through this: the widget must never throw into the host page. */
function guard<A extends unknown[]>(fn: (...args: A) => unknown) {
  return (...args: A) => {
    try {
      Promise.resolve(fn(...args)).catch(report);
    } catch (error) {
      report(error);
    }
  };
}

async function fetchJourney(id: string) {
  const res = await fetch(`${api}/v1/agents/${encodeURIComponent(agent)}/journeys/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`journey "${id}": HTTP ${res.status}`);
  return parseJourney(await res.json());
}

/** Starts playback; only called after the visitor clicked "Show me" or "Do it for me" (plan 5.3 Consent, Drive mode). */
async function begin(id: string, mode: 'guide' | 'drive' = 'guide') {
  const journey = await fetchJourney(id);
  if (innerWidth < MOBILE_MAX_PX) return getUi().list(journey);
  return play(getUi(), journey, 0, mode);
}

const describe = async (id: string) => {
  const j = await fetchJourney(id);
  return { title: j.title, steps: j.steps.length, description: j.description };
};

async function startJourney(id: string) {
  if (!enabled) return;
  const journey = await fetchJourney(id);
  // Consent: the host page (like the LLM) can only show the offer; playback starts on the visitor's click.
  getUi().offer(journey.title, journey.steps.length, guard(() => begin(id)), () => {});
}

window.JourneyAgent = { startJourney: guard(startJourney), dismiss: guard(stop) };

// Design tab preview (apps/dashboard preview.html): draws the chat with the settings the dashboard posts; no network.
const preview = guard(() => {
  addEventListener('message', (e) => {
    const data = e.data as { type?: string; name?: string; appearance?: Appearance; conversation?: Conversation; default_mode?: 'guide' | 'drive' } | null;
    if (e.source !== parent || data?.type !== 'ja-preview' || !data.appearance) return;
    ui?.host.remove();
    ui = null;
    position = data.appearance.position === 'left' ? 'left' : 'right';
    mount(data.name ?? 'Assistant', data.appearance, { api: '', agent: '', onAccept: () => {}, conversation: data.conversation, defaultMode: data.default_mode })
      .demo(data.name ?? 'Assistant');
  });
  parent.postMessage({ type: 'ja-preview-ready' }, '*'); // carries no data
});

const init = guard(async () => {
  if (settings.preview) return preview();
  if (!api || !agent) throw new Error('the script tag needs data-api and data-agent');
  const res = await fetch(`${api}/v1/agents/${encodeURIComponent(agent)}/config`);
  if (!res.ok) throw new Error(`agent config: HTTP ${res.status}`);
  const config = (await res.json()) as { enabled: boolean; name: string; appearance?: Appearance; conversation?: Conversation; default_mode?: 'guide' | 'drive'; server_voice?: boolean };
  // Kill switch (plan 5.3): a disabled agent renders nothing, and a walkthrough in progress is dropped.
  if (!config.enabled) return stop();
  enabled = true;
  const look = config.appearance;
  const options = { api, agent, onAccept: guard(begin), conversation: config.conversation, defaultMode: config.default_mode, describe, serverVoice: config.server_voice === true };
  // Hidden pages: no chat button there, but a walkthrough already under way carries on.
  let chat: Chat | null = null;
  if (!look || !hiddenOn(look.hidden_pages, location.pathname)) {
    chat = look ? mount(config.name, look, options) : new Chat(getUi(), { ...options, title: config.name });
  }
  onNarrate((text) => chat?.narrate(text));
  onProgress((id, status, step) => {
    if (status === 'done') markDone(agent, id);
    track(api, agent, id, status, step);
  });
  const progress = loadProgress();
  if (progress) await play(getUi(), progress.journey, progress.index, progress.mode, progress.assist);
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
