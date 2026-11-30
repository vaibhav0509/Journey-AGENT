// One agent: header with the kill switch, then the tabs in TAB_LABELS.
import { useEffect, useState } from 'react';
import { api, type AgentDetail, type AgentSettings, type Limits } from './api.ts';
import { CapabilitiesForm, ConversationForm } from './Conversation.tsx';
import { Design } from './Design.tsx';
import { Knowledge } from './Knowledge.tsx';
import { Monitor } from './Monitor.tsx';
import { TestChat } from './TestChat.tsx';
import { Walkthroughs } from './Walkthroughs.tsx';

export type Tab = 'monitor' | 'instructions' | 'knowledge' | 'walkthroughs' | 'conversation' | 'capabilities' | 'chat' | 'design' | 'settings' | 'embed';

const TAB_LABELS: Record<Tab, string> = {
  monitor: 'Monitor', instructions: 'Instructions', knowledge: 'Knowledge', walkthroughs: 'Walkthroughs', conversation: 'Conversation', capabilities: 'Capabilities',
  chat: 'Test chat', design: 'Design', settings: 'Settings', embed: 'Embed',
};
const SAVED_TABS: Tab[] = ['instructions', 'conversation', 'capabilities', 'settings', 'design'];
const MAX_SYSTEM_MD = 20_000; // same limit as the server (apps/server/src/agents.ts)

const LIMIT_FIELDS: [keyof Limits, string, string][] = [
  ['max_message_chars', 'Longest visitor message', 'characters'],
  ['max_turns', 'Messages per chat', 'replies before the chat asks for a reload'],
  ['requests_per_minute_per_ip', 'Messages per minute, per visitor', 'by IP address'],
  ['requests_per_minute_per_session', 'Messages per minute, per chat', ''],
  ['daily_token_cap', 'Daily token budget', 'the agent pauses until midnight UTC once it’s used'],
];

const settingsOf = ({ id: _id, journeys: _j, ...s }: AgentDetail): AgentSettings => s;

export function AgentPage({ agentId, tab, onTab, onSaved }: { agentId: string; tab: Tab; onTab: (t: Tab) => void; onSaved: () => void }) {
  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [draft, setDraft] = useState<AgentSettings | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    api.agent(agentId).then((a) => (setAgent(a), setDraft(settingsOf(a))), (e: Error) => setLoadError(e.message));
  }, [agentId]);

  if (loadError) return <p className="error" role="alert">Couldn’t open this agent: {loadError}</p>;
  if (!agent || !draft) return <p className="muted">Loading…</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(settingsOf(agent));
  const saved = (a: AgentDetail) => (setAgent(a), setDraft(settingsOf(a)), onSaved());

  return (
    <>
      <header className="agent-head">
        <div>
          <h1>{agent.name}</h1>
          <p className="muted">
            {agent.enabled ? 'Live on ' : 'Off. Hidden on '}
            {agent.allowed_domains.join(', ')}
          </p>
        </div>
        <KillSwitch agent={agent} onSaved={(a) => (setAgent(a), setDraft((d) => d && { ...d, enabled: a.enabled }), onSaved())} />
      </header>

      <div className="tabs" role="tablist">
        {(Object.keys(TAB_LABELS) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className="tab" onClick={() => onTab(t)}>
            {TAB_LABELS[t]}
            {t === 'walkthroughs' && <span className="count">{agent.journeys.length}</span>}
          </button>
        ))}
      </div>

      <section role="tabpanel" className="panel">
        {tab === 'instructions' && (
          <>
            <p className="lead">What the agent knows and how it talks. The platform adds fixed safety rules after this text, so it can’t switch them off.</p>
            <label htmlFor="system-md">system.md</label>
            <textarea
              id="system-md"
              className="code"
              spellCheck
              value={draft.system_md}
              maxLength={MAX_SYSTEM_MD}
              onChange={(e) => setDraft({ ...draft, system_md: e.target.value })}
            />
            <p className="hint">{draft.system_md.length.toLocaleString()} of {MAX_SYSTEM_MD.toLocaleString()} characters</p>
          </>
        )}
        {tab === 'knowledge' && <Knowledge agentId={agent.id} />}
        {tab === 'settings' && <SettingsForm draft={draft} setDraft={setDraft} />}
        {tab === 'walkthroughs' && <Walkthroughs agentId={agent.id} domains={agent.allowed_domains} journeys={agent.journeys} onChange={(journeys) => setAgent({ ...agent, journeys })} />}
        {tab === 'chat' && <TestChat agentId={agent.id} maxChars={agent.limits.max_message_chars} enabled={agent.enabled} />}
        {tab === 'design' && <Design draft={draft} onChange={(appearance) => setDraft({ ...draft, appearance })} />}
        {tab === 'conversation' && <ConversationForm draft={draft} journeys={agent.journeys} onChange={(conversation) => setDraft({ ...draft, conversation })} />}
        {tab === 'capabilities' && <CapabilitiesForm draft={draft} journeys={agent.journeys} onChange={(capabilities) => setDraft({ ...draft, capabilities })} />}
        {tab === 'embed' && <Embed agent={agent} />}
        {tab === 'monitor' && <Monitor agentId={agent.id} journeys={agent.journeys} />}
      </section>

      {SAVED_TABS.includes(tab) && <SaveBar dirty={dirty} onReset={() => setDraft(settingsOf(agent))} onSave={() => api.saveAgent(agent.id, { ...draft, allowed_domains: draft.allowed_domains.filter(Boolean) }).then(saved)} />}
    </>
  );
}

function KillSwitch({ agent, onSaved }: { agent: AgentDetail; onSaved: (a: AgentDetail) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  // Saves the stored settings with only `enabled` flipped, never unsaved edits from the tabs.
  const flip = () =>
    api.saveAgent(agent.id, { ...settingsOf(agent), enabled: !agent.enabled }).then(
      (a) => (setConfirming(false), onSaved(a)),
      (e: Error) => setError(e.message),
    );
  if (!agent.enabled) return <button className="primary" onClick={flip}>Turn on</button>;
  if (!confirming) return <button className="danger-ghost" onClick={() => setConfirming(true)}>Turn off</button>;
  return (
    <div className="confirm" role="group" aria-label="Confirm turning off">
      <p>Visitors stop seeing the chat on every site within a minute.</p>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="danger" onClick={flip}>Turn off now</button>
        <button className="ghost" onClick={() => setConfirming(false)}>Keep it on</button>
      </div>
    </div>
  );
}

function SettingsForm({ draft, setDraft }: { draft: AgentSettings; setDraft: (d: AgentSettings) => void }) {
  return (
    <div className="form-grid">
      <div>
        <label htmlFor="name">Name visitors see</label>
        <input id="name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </div>
      <div>
        <label htmlFor="domains">Websites it runs on</label>
        <textarea
          id="domains"
          className="code short"
          value={draft.allowed_domains.join('\n')}
          onChange={(e) => setDraft({ ...draft, allowed_domains: e.target.value.split('\n').map((d) => d.trim()) })}
        />
        <p className="hint">One hostname per line, like www.example.com. Pages anywhere else are refused.</p>
      </div>
      <fieldset>
        <legend>Limits</legend>
        {LIMIT_FIELDS.map(([key, label, hint]) => (
          <div key={key} className="limit">
            <label htmlFor={key}>{label}</label>
            <input
              id={key}
              type="number"
              min={1}
              step={1}
              value={draft.limits[key]}
              onChange={(e) => setDraft({ ...draft, limits: { ...draft.limits, [key]: e.target.valueAsNumber } })}
            />
            {hint && <span className="hint">{hint}</span>}
          </div>
        ))}
      </fieldset>
    </div>
  );
}

function SaveBar({ dirty, onSave, onReset }: { dirty: boolean; onSave: () => Promise<unknown>; onReset: () => void }) {
  const [state, setState] = useState<{ busy?: boolean; done?: boolean; error?: string }>({});
  useEffect(() => {
    if (dirty) setState({});
  }, [dirty]);
  const save = () => {
    setState({ busy: true });
    onSave().then(() => setState({ done: true }), (e: Error) => setState({ error: e.message }));
  };
  return (
    <div className="savebar" aria-live="polite">
      {state.error ? <p className="error">Not saved: {state.error}</p> : <p className="muted">{dirty ? 'Unsaved changes. Saving makes them live.' : state.done ? 'Saved. It’s live now.' : 'No changes.'}</p>}
      <div className="row">
        {dirty && <button className="ghost" onClick={onReset}>Discard</button>}
        <button className="primary" disabled={!dirty || state.busy} onClick={save}>{state.busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </div>
  );
}

function Embed({ agent }: { agent: AgentDetail }) {
  const [copied, setCopied] = useState(false);
  const origin = location.origin;
  const snippet = `<script src="${origin}/widget.js" data-api="${origin}" data-agent="${agent.id}" async></script>`;
  const copy = () =>
    navigator.clipboard.writeText(snippet).then(
      () => (setCopied(true), setTimeout(() => setCopied(false), 2000)),
      () => setCopied(false),
    );
  return (
    <>
      <p className="lead">Add this before <code>&lt;/body&gt;</code> on every page of {agent.allowed_domains[0]}. Add <code>data-position="left"</code> to move the chat button to the left corner.</p>
      <pre className="snippet"><code>{snippet}</code></pre>
      <div className="row">
        <button className="primary" onClick={copy}>{copied ? 'Copied' : 'Copy snippet'}</button>
      </div>
    </>
  );
}
