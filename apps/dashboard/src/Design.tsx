// Design: how the widget looks on the site, with the real widget drawn live on a stand-in page (public/preview.html).
import { useEffect, useRef, useState } from 'react';
import type { AgentSettings, Appearance } from './api.ts';
import { Lines } from './Conversation.tsx';

const LAYOUTS: [Appearance['layout'], Appearance['position'], string][] = [
  ['popover', 'right', 'Window, right'],
  ['popover', 'left', 'Window, left'],
  ['panel', 'right', 'Side panel, right'],
  ['panel', 'left', 'Side panel, left'],
];

/** The real widget on a stand-in page, redrawn with the unsaved settings on every change. */
export function Preview({ draft }: { draft: AgentSettings }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  // The preview page says when the widget is listening; every change is then posted to it.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => e.source === frame.current?.contentWindow && e.data?.type === 'ja-preview-ready' && setReady(true);
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []);
  const { name, appearance, conversation, capabilities } = draft;
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: 'ja-preview', name, appearance, conversation, default_mode: capabilities.default_mode }, location.origin);
  }, [ready, name, appearance, conversation, capabilities.default_mode]);
  return (
    <div className="design-preview">
      <p className="label">Preview</p>
      <iframe ref={frame} src="/dashboard/preview.html" title="Widget preview" />
    </div>
  );
}

export function Design({ draft, onChange }: { draft: AgentSettings; onChange: (a: Appearance) => void }) {
  const a = draft.appearance;
  const set = <K extends keyof Appearance>(key: K, value: Appearance[K]) => onChange({ ...a, [key]: value });

  const color = /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#3346d3';

  return (
    <div className="design">
      <div className="design-form">
        <p className="lead">Changes show in the preview at once and reach your site within a minute of saving. The snippet stays the same.</p>

        <fieldset className="layouts">
          <legend>Layout</legend>
          {LAYOUTS.map(([layout, position, label]) => (
            <label key={label} className={a.layout === layout && a.position === position ? 'layout on' : 'layout'}>
              <input type="radio" name="layout" checked={a.layout === layout && a.position === position} onChange={() => onChange({ ...a, layout, position })} />
              <span className={`thumb ${layout} ${position}`} aria-hidden="true"><span /></span>
              {label}
            </label>
          ))}
        </fieldset>

        <div className="form-grid two">
          <div>
            <span className="label" id="launcher-label">Chat button</span>
            <div className="segmented" role="group" aria-labelledby="launcher-label">
              <button type="button" aria-pressed={a.launcher === 'icon'} onClick={() => set('launcher', 'icon')}>Round icon</button>
              <button type="button" aria-pressed={a.launcher === 'pill'} onClick={() => set('launcher', 'pill')}>Button with text</button>
              <button type="button" aria-pressed={a.launcher === 'orb'} onClick={() => set('launcher', 'orb')}>Energy orb</button>
            </div>
          </div>
          {a.launcher === 'pill' && (
            <div>
              <label htmlFor="launcher-text">Button text</label>
              <input id="launcher-text" maxLength={30} value={a.launcher_label} onChange={(e) => set('launcher_label', e.target.value)} />
            </div>
          )}
        </div>

        <div className="form-grid two">
          <div>
            <label htmlFor="chat-title">Chat title</label>
            <input id="chat-title" maxLength={40} value={a.title} placeholder={draft.name} onChange={(e) => set('title', e.target.value)} />
          </div>
          <div>
            <label htmlFor="chat-subtitle">Subtitle</label>
            <input id="chat-subtitle" maxLength={80} value={a.subtitle} placeholder="Usually replies in seconds" onChange={(e) => set('subtitle', e.target.value)} />
          </div>
        </div>
        <p className="hint">At the top of the chat. Leave the title empty to use the agent’s name.</p>

        <label htmlFor="color">Colour</label>
        <div className="color-field">
          <input type="color" aria-label="Pick a colour" value={color} onChange={(e) => set('color', e.target.value)} />
          <input id="color" className="code" value={a.color} maxLength={7} onChange={(e) => set('color', e.target.value.trim())} />
        </div>
        <p className="hint">Used for the button, your visitor’s messages and the walkthrough offer. Pick one with enough contrast against white text.</p>

        <label htmlFor="greeting">Greeting bubble</label>
        <textarea id="greeting" rows={2} maxLength={200} value={a.greeting} placeholder="Need a hand? I can show you around." onChange={(e) => set('greeting', e.target.value)} />
        <p className="hint">Shown next to the chat button once per visit. Leave it empty for none.</p>

        <label htmlFor="waiting">Waiting messages</label>
        <Lines id="waiting" value={a.waiting} placeholder={'Looking that up…\nAlmost there…'} onChange={(w) => set('waiting', w)} />
        <p className="hint">One per line, up to 5. Shown in turn next to animated dots while a reply is on its way. Leave empty for dots only.</p>

        <label htmlFor="placeholder">Message box text</label>
        <input id="placeholder" maxLength={80} value={a.placeholder} onChange={(e) => set('placeholder', e.target.value)} />

        <label htmlFor="footer">Caption under the message box</label>
        <input id="footer" maxLength={120} value={a.footer} placeholder="AI can make mistakes. Check important information." onChange={(e) => set('footer', e.target.value)} />

        <label htmlFor="hidden-pages">Pages without the chat</label>
        <Lines id="hidden-pages" className="code short" value={a.hidden_pages} placeholder={'/checkout\n/billing/*'} onChange={(p) => set('hidden_pages', p)} />
        <p className="hint">One path per line. <code>/billing</code> hides that page, <code>/billing/*</code> it and everything under it. A walkthrough already under way carries on.</p>
      </div>

      <Preview draft={draft} />
    </div>
  );
}
