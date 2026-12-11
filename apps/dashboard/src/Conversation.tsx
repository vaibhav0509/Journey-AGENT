// Conversation: what the chat says and suggests before the visitor types. Capabilities: which walkthroughs it may offer and how.
import { useEffect, useState } from 'react';
import type { JourneyVersion } from '@journey-agent/step-format';
import type { AgentSettings, Capabilities, Conversation as Conv } from './api.ts';
import { Preview } from './Design.tsx';

const toList = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);

/** One entry per line. Keeps its own text so blank lines survive while typing; the list it reports has none. */
export function Lines({ id, value, onChange, placeholder, className = 'short' }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; className?: string }) {
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => {
    if (toList(text).join('\n') !== value.join('\n')) setText(value.join('\n')); // Discard or a reload changed it
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <textarea id={id} className={className} value={text} placeholder={placeholder} onChange={(e) => (setText(e.target.value), onChange(toList(e.target.value)))} />;
}

export function ConversationForm({ draft, journeys, onChange }: { draft: AgentSettings; journeys: JourneyVersion[]; onChange: (c: Conv) => void }) {
  const c = draft.conversation;
  const set = (patch: Partial<Conv>) => onChange({ ...c, ...patch });
  const setPage = (i: number, patch: Partial<Conv['pages'][number]>) => set({ pages: c.pages.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const items = c.checklist.items;
  const setItems = (next: typeof items) => set({ checklist: { ...c.checklist, items: next } });

  return (
    <div className="design">
      <div className="design-form">
        <p className="lead">What visitors see when they open the chat, before they type. Suggestions and checklist items are a nudge: a walkthrough still starts only when the visitor clicks.</p>

        <label htmlFor="starters">Opening messages</label>
        <Lines id="starters" value={c.starters} onChange={(starters) => set({ starters })} placeholder={'Hi! I can answer questions or show you around.'} />
        <p className="hint">One message per line, up to 3. Sent by the assistant when the chat opens.</p>

        <label htmlFor="suggestions">Suggested questions</label>
        <Lines id="suggestions" value={c.suggestions} onChange={(suggestions) => set({ suggestions })} placeholder={'How do I contact you?\nWhat do you work on?'} />
        <p className="hint">One per line, up to 6. Shown as buttons; a click sends the question.</p>

        <fieldset>
          <legend>Different messages on some pages</legend>
          {c.pages.map((p, i) => (
            <div key={i} className="page-rule">
              <div className="row spread">
                <label htmlFor={`page-${i}`}>Page</label>
                <button className="ghost small" onClick={() => set({ pages: c.pages.filter((_, j) => j !== i) })}>Remove</button>
              </div>
              <input id={`page-${i}`} className="code" value={p.path} placeholder="/pricing or /docs/*" onChange={(e) => setPage(i, { path: e.target.value.trim() })} />
              <label htmlFor={`page-${i}-starters`}>Opening messages</label>
              <Lines id={`page-${i}-starters`} value={p.starters} onChange={(starters) => setPage(i, { starters })} />
              <label htmlFor={`page-${i}-suggestions`}>Suggested questions</label>
              <Lines id={`page-${i}-suggestions`} value={p.suggestions} onChange={(suggestions) => setPage(i, { suggestions })} />
            </div>
          ))}
          <button className="ghost" disabled={c.pages.length >= 20} onClick={() => set({ pages: [...c.pages, { path: '/', starters: [], suggestions: [] }] })}>Add a page</button>
          <p className="hint">The first page that matches wins; other pages use the messages above.</p>
        </fieldset>

        <fieldset>
          <legend>Get-started checklist</legend>
          <label htmlFor="checklist-title">Title</label>
          <input id="checklist-title" maxLength={80} value={c.checklist.title} placeholder="Get started" onChange={(e) => set({ checklist: { ...c.checklist, title: e.target.value } })} />
          {items.map((item, i) => (
            <div key={i} className="checklist-row">
              <input aria-label={`Item ${i + 1} text`} maxLength={80} value={item.label} placeholder="Send your first message" onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <select aria-label={`Item ${i + 1} walkthrough`} value={item.journey_id} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, journey_id: e.target.value } : x)))}>
                {journeys.map((j) => <option key={j.journey_id} value={j.journey_id}>{j.title}</option>)}
              </select>
              <button className="ghost small" aria-label={`Remove item ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <button className="ghost" disabled={!journeys.length || items.length >= 8} onClick={() => setItems([...items, { label: journeys[0].title, journey_id: journeys[0].journey_id }])}>Add an item</button>
          <p className="hint">{journeys.length ? 'Up to 8. Shown at the top of the chat; a click starts that walkthrough (it never does steps for them until they press Do it for me). Ticks are kept in the visitor’s browser only.' : 'Record a walkthrough first.'}</p>
        </fieldset>

        <label className="check">
          <input type="checkbox" checked={c.voice} onChange={(e) => set({ voice: e.target.checked })} />
          <span>Voice: visitors can speak their question and hear the reply</span>
        </label>
        <p className="hint">Uses the visitor’s browser speech, at no cost. The mic shows in Chrome, Edge and Safari (not Firefox); reading aloud works everywhere and stays off until the visitor turns it on or speaks.</p>
      </div>
      <Preview draft={draft} />
    </div>
  );
}

export function CapabilitiesForm({ draft, journeys, onChange }: { draft: AgentSettings; journeys: JourneyVersion[]; onChange: (c: Capabilities) => void }) {
  const c = draft.capabilities;
  const off = new Set(c.off_journeys);
  const toggle = (id: string, on: boolean) => onChange({ ...c, off_journeys: on ? c.off_journeys.filter((x) => x !== id) : [...c.off_journeys, id] });
  return (
    <div className="form-grid">
      <fieldset>
        <legend>Walkthroughs the agent offers</legend>
        {journeys.length === 0 && <p className="muted">No walkthroughs yet.</p>}
        {journeys.map((j) => (
          <label key={j.journey_id} className="check">
            <input type="checkbox" checked={!off.has(j.journey_id)} onChange={(e) => toggle(j.journey_id, e.target.checked)} />
            <span>{j.title}<span className="hint"> · {j.steps.length} steps</span></span>
          </label>
        ))}
        <p className="hint">Unticked walkthroughs stay saved but the chat never offers them. Checklist items still can.</p>
      </fieldset>

      <label className="check">
        <input type="checkbox" checked={c.this_page_only} onChange={(e) => onChange({ ...c, this_page_only: e.target.checked })} />
        <span>Only offer walkthroughs that start on the visitor’s page</span>
      </label>

      <div>
        <span className="label" id="mode-label">Main button on an offer</span>
        <div className="segmented" role="group" aria-labelledby="mode-label">
          <button type="button" aria-pressed={c.default_mode === 'guide'} onClick={() => onChange({ ...c, default_mode: 'guide' })}>Show me (visitor clicks)</button>
          <button type="button" aria-pressed={c.default_mode === 'drive'} onClick={() => onChange({ ...c, default_mode: 'drive' })}>Do it for me</button>
        </div>
        <p className="hint">“Do it for me” clicks through the steps, but never sends, deletes, pays or types a visitor’s details; the visitor does those.</p>
      </div>

      <label className="check">
        <input type="checkbox" checked disabled />
        <span>Ask before starting a walkthrough<span className="hint"> · always on: nothing moves on the page until the visitor clicks</span></span>
      </label>
    </div>
  );
}
