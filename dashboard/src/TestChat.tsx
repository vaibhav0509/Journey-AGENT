// Test chat: talk to the agent as a visitor would, with its saved instructions and walkthroughs, without embedding it.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type ChatLine } from './api.ts';

interface Line extends ChatLine {
  offer?: { title: string; steps: number };
  sources?: { title: string; url: string | null }[];
  failed?: boolean;
}

export function TestChat({ agentId, maxChars, enabled }: { agentId: string; maxChars: number; enabled: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const update = (patch: (l: Line) => Line) => setLines((all) => [...all.slice(0, -1), patch(all[all.length - 1])]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    // Failed replies stay on screen but aren't sent back as history.
    const history = lines.filter((l) => !l.failed).map(({ role, text }) => ({ role, text }));
    setLines((all) => [...all, { role: 'user', text: message }, { role: 'assistant', text: '' }]);
    setText('');
    setError('');
    setBusy(true);
    abort.current = new AbortController();
    try {
      await api.testChat(agentId, history, message, (ev) => {
        if (ev.type === 'text') update((l) => ({ ...l, text: l.text + ev.text }));
        else if (ev.type === 'offer') update((l) => ({ ...l, offer: { title: ev.title, steps: ev.steps } }));
        else if (ev.type === 'sources') update((l) => ({ ...l, sources: ev.sources }));
        else if (ev.type === 'error') update((l) => ({ ...l, text: ev.message, failed: true }));
      }, abort.current.signal);
    } catch (err) {
      if (abort.current.signal.aborted) return;
      setError((err as Error).message);
      setLines((all) => all.slice(0, -2)); // the message wasn't answered; put it back in the box
      setText(message);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => (abort.current?.abort(), setLines([]), setError(''), setBusy(false));

  return (
    <>
      <p className="lead">
        Chat with the agent the way a visitor would, using what’s saved now. Replies use real tokens from the daily budget.
        {!enabled && ' It works while the agent is off, so you can try it before turning it on.'}
      </p>
      <div className="chat" aria-live="polite">
        {!lines.length && <p className="muted">Ask something a visitor might ask, like “How do I get in touch?”</p>}
        {lines.map((l, i) => (
          <div key={i} className={`bubble ${l.role}${l.failed ? ' failed' : ''}`}>
            <p>{l.text || (busy && i === lines.length - 1 ? '…' : '')}</p>
            {l.sources && <p className="sources">Sources: {l.sources.map((s) => s.title).join(', ')}</p>}
            {l.offer && <p className="offer">Offers the walkthrough <strong>{l.offer.title}</strong> ({l.offer.steps} {l.offer.steps === 1 ? 'step' : 'steps'})</p>}
          </div>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="row chat-form" onSubmit={send}>
        <label htmlFor="chat-input" className="visually-hidden">Message</label>
        <input id="chat-input" value={text} maxLength={maxChars} onChange={(e) => setText(e.target.value)} placeholder="Type a message" autoComplete="off" />
        <button className="primary" disabled={busy}>{busy ? 'Replying…' : 'Send'}</button>
        {!!lines.length && <button type="button" className="ghost" onClick={reset}>New chat</button>}
      </form>
    </>
  );
}
