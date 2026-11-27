import { parseJourney } from '@journey-agent/step-format';
import { Chat } from './chat.ts';
import { loadProgress, play, stop } from './player.ts';
import { Ui } from './ui.ts';

export interface JourneyAgentApi {
  startJourney(id: string): void;
  dismiss(): void;
}

export interface JourneyAgentConfig {
  api: string;
  agent: string;
  /** Corner for the chat button; "left" when the site already uses the bottom-right corner. */
  position?: 'left' | 'right';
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
const getUi = () => (ui ??= new Ui(settings.position === 'left' ? 'left' : 'right'));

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

/** Starts playback; only called after the visitor accepted an offer. */
async function begin(id: string) {
  const journey = await fetchJourney(id);
  if (innerWidth < MOBILE_MAX_PX) return getUi().list(journey);
  return play(getUi(), journey, 0, 'guide');
}

async function startJourney(id: string) {
  if (!enabled) return;
  const journey = await fetchJourney(id);
  // Consent: the host page (like the LLM) can only show the offer; playback starts on the visitor's click.
  getUi().offer(journey.title, journey.steps.length, guard(() => begin(id)), () => {});
}

window.JourneyAgent = { startJourney: guard(startJourney), dismiss: guard(stop) };

const init = guard(async () => {
  if (!api || !agent) throw new Error('the script tag needs data-api and data-agent');
  const res = await fetch(`${api}/v1/agents/${encodeURIComponent(agent)}/config`);
  if (!res.ok) throw new Error(`agent config: HTTP ${res.status}`);
  const config = (await res.json()) as { enabled: boolean; name: string };
  // Kill switch (plan 5.3): a disabled agent renders nothing, and a walkthrough in progress is dropped.
  if (!config.enabled) return stop();
  enabled = true;
  new Chat(getUi(), { api, agent, title: config.name, onAccept: guard(begin) });
  const progress = loadProgress();
  if (progress) await play(getUi(), progress.journey, progress.index, progress.mode);
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
