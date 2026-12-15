// The sandbox browser (a Chromium on the server) shown as a live picture you click and type into.
// Browse: clicks only move around the site. Record: each click or typed field becomes a step in the walkthrough beside it.
import { useEffect, useRef, useState } from 'react';
import type { Step } from '@journey-agent/step-format';
import { api, type SandboxEvent, type SandboxInput } from './api.ts';

const MOVE_EVERY_MS = 50;
const clamp = (n: number) => Math.max(-5000, Math.min(5000, n)); // the server's wheel limit

export type BrowserState = Extract<SandboxEvent, { type: 'state' }>['state'];
export interface Session {
  id: string;
  width: number;
  height: number;
}

export function Browser({ session, onSteps, onState, onClosed, actions }: {
  session: Session;
  /** Every step recorded in this session so far (Undo in the page can remove the last one). */
  onSteps: (steps: Step[], notUnique: string[]) => void;
  onState: (state: BrowserState) => void;
  onClosed: (reason: string) => void;
  /** Extra toolbar buttons (Test). */
  actions?: React.ReactNode;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLImageElement>(null);
  const [url, setUrl] = useState('');
  const [state, setState] = useState<BrowserState>('starting');
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const queue = useRef(Promise.resolve());
  const lastMove = useRef(0);
  const pending = useRef<{ type: 'move'; x: number; y: number } | { type: 'wheel'; dx: number; dy: number } | null>(null);
  const callbacks = useRef({ onSteps, onState, onClosed });
  callbacks.current = { onSteps, onState, onClosed };
  // How long a click or key takes to show up in the picture: the number that tells network lag from slow rendering.
  const sentAt = useRef(0);
  const [lag, setLag] = useState<number | null>(null);
  // Fast typing goes as one request instead of one per key (each waited for its own round trip).
  const typed = useRef('');
  const typedTimer = useRef(0);
  const flushTyped = () => {
    clearTimeout(typedTimer.current);
    if (!typed.current) return;
    const text = typed.current;
    typed.current = '';
    send({ type: 'type', text });
  };
  /** Shows the click at once, before the server's picture catches up. */
  const ripple = (e: { clientX: number; clientY: number }) => {
    const box = screen.current;
    if (!box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const r = box.getBoundingClientRect();
    const dot = document.createElement('span');
    Object.assign(dot.style, { position: 'absolute', left: `${e.clientX - r.left - 10}px`, top: `${e.clientY - r.top - 10}px`, width: '20px', height: '20px', borderRadius: '50%', border: '2px solid #4f7cff', pointerEvents: 'none' });
    box.append(dot);
    dot.animate([{ transform: 'scale(0.4)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }], 350).onfinish = () => dot.remove();
  };

  useEffect(() => {
    const abort = new AbortController();
    api
      .sandboxEvents(session.id, (e) => {
        if (e.type === 'frame' && frame.current) {
          frame.current.src = `data:image/jpeg;base64,${e.data}`; // no re-render per frame
          if (sentAt.current) (setLag(Math.round(performance.now() - sentAt.current)), (sentAt.current = 0)); // once per input, not per frame
        }
        else if (e.type === 'url') setUrl(e.url);
        else if (e.type === 'steps') (setRecording(!e.paused), callbacks.current.onSteps(e.steps, e.not_unique));
        else if (e.type === 'state') {
          setState(e.state);
          callbacks.current.onState(e.state);
          if (e.state === 'closed') callbacks.current.onClosed(e.reason ?? 'The browser closed.');
        }
      }, abort.signal)
      .catch((err: Error) => !abort.signal.aborted && setError(err.message));
    return () => abort.abort();
  }, [session.id]);

  // Inputs go one at a time and in order, so typed text arrives as typed. While one waits, further moves replace it
  // and wheel deltas add up, so a click never queues behind a backlog of mouse moves (that backlog was the lag).
  const send = (input: SandboxInput) => {
    if (input.type !== 'move' && input.type !== 'wheel' && input.type !== 'type') flushTyped(); // typed text goes before whatever comes next
    if (input.type === 'click' || input.type === 'key') sentAt.current = performance.now();
    const p = pending.current;
    if (p?.type === 'move' && input.type === 'move') return void ((p.x = input.x), (p.y = input.y));
    if (p?.type === 'wheel' && input.type === 'wheel') return void ((p.dx = clamp(p.dx + input.dx)), (p.dy = clamp(p.dy + input.dy)));
    const item = input.type === 'move' ? (pending.current = { ...input, type: 'move' }) : input.type === 'wheel' ? (pending.current = { ...input }) : ((pending.current = null), input); // keep order around clicks and keys
    queue.current = queue.current.then(() => {
      if (pending.current === item) pending.current = null; // sent with its latest values; new ones start a new item
      return api.sandboxInput(session.id, item).catch(() => {});
    });
  };
  const point = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) * session.width) / r.width), y: Math.round(((e.clientY - r.top) * session.height) / r.height) };
  };
  const live = state === 'recording'; // the browser takes input (Browse or Record)

  // Wheel needs a non-passive listener so the dashboard itself doesn't scroll.
  useEffect(() => {
    const el = screen.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => (e.preventDefault(), live && send({ type: 'wheel', dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) }));
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const mode = (record: boolean) => api.sandboxMode(session.id, record).then(() => setRecording(record), (e: Error) => setError(e.message));

  return (
    <div className="browser">
      <div className="browser-bar">
        <div className="segmented" role="group" aria-label="Mode">
          <button aria-pressed={!recording} disabled={!live} onClick={() => mode(false)}>Browse</button>
          <button aria-pressed={recording} className="rec" disabled={!live} onClick={() => mode(true)}>Record</button>
        </div>
        {actions}
        <button className="ghost small" onClick={() => send({ type: 'back' })} disabled={!live} aria-label="Back">←</button>
        <button className="ghost small" onClick={() => send({ type: 'reload' })} disabled={!live} aria-label="Reload">↻</button>
        <span className="address" title={url}>{url || 'Opening…'}</span>
        {lag !== null && <span className="meta" title="Time from your last click or key to the new picture">{lag} ms</span>}
        <span className={`rec-state ${state === 'recording' && recording ? 'recording' : ''}`}>
          {state === 'replaying' ? 'Testing' : state === 'starting' ? 'Starting' : recording ? 'Recording' : 'Browsing'}
        </span>
      </div>
      <div
        ref={screen}
        className={live ? 'screen live' : 'screen'}
        tabIndex={0}
        aria-label="Your website in the sandbox browser. Click and type here."
        style={{ aspectRatio: `${session.width} / ${session.height}` }}
        onMouseMove={(e) => {
          if (!live || Date.now() - lastMove.current < MOVE_EVERY_MS) return;
          lastMove.current = Date.now();
          send({ type: 'move', ...point(e) });
        }}
        onClick={(e) => (screen.current?.focus(), live && (ripple(e), send({ type: 'click', ...point(e) })))}
        onKeyDown={(e) => {
          if (!live || e.metaKey || e.ctrlKey || ['Shift', 'Alt', 'Meta', 'Control', 'CapsLock'].includes(e.key)) return; // leave Cmd/Ctrl shortcuts (paste) to the dashboard
          e.preventDefault();
          const key = e.key === 'Spacebar' ? ' ' : e.key;
          if (key.length !== 1) return send({ type: 'key', key }); // Enter, Tab, arrows...: sent after any typed text
          typed.current += key;
          if (typed.current.length >= 64) return flushTyped();
          clearTimeout(typedTimer.current);
          typedTimer.current = window.setTimeout(flushTyped, 40);
        }}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (live && text) (e.preventDefault(), send({ type: 'text', text: text.slice(0, 2000) }));
        }}
      >
        <img ref={frame} alt="" draggable={false} />
      </div>
      {error && <p className="error browser-error" role="alert">{error}</p>}
    </div>
  );
}
