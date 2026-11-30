// Walkthroughs: a list, and an editor with the steps on the left and the sandbox browser on the right.
// Record in the browser to add steps, Test to replay them (and take masked screenshots), then Save to make them live.
import { useEffect, useRef, useState } from 'react';
import type { JourneyVersion, Step } from '@journey-agent/step-format';
import { api, type Shot, type StepResult } from './api.ts';
import { Browser, type BrowserState, type Session } from './Browser.tsx';

const ACTION: Record<Step['type'], string> = {
  click: 'Click', type: 'Type into', press: 'Press a key in', hover: 'Point at', highlight: 'Show', goto: 'Go to', scroll: 'Scroll to', wait: 'Wait for',
};

const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
/** Same as replayKey() in apps/server/src/sandbox.ts: a change here needs a new passing test before saving. */
const replayKey = (j: JourneyVersion) =>
  JSON.stringify([j.start_url ?? '', j.steps.map((s) => [s.type, s.selector, s.fallback_selectors, s.url ?? '', s.key ?? '', s.value_source])]);
/** What a visitor would recognise: the accessible name or text in the selector, else the selector itself. */
const target = (s: Step) => s.url ?? /name="([^"]+)"|text="([^"]+)"/.exec(s.selector)?.slice(1).find(Boolean) ?? s.selector;

export function Walkthroughs({ agentId, domains, journeys, onChange }: { agentId: string; domains: string[]; journeys: JourneyVersion[]; onChange: (j: JourneyVersion[]) => void }) {
  // A fresh key per opening keeps the editor (and its browser) alive across saves, even when a new walkthrough gets its id.
  const [editing, setEditing] = useState<{ key: number; id: string | null } | null>(null);

  if (editing) {
    const journey = editing.id ? journeys.find((j) => j.journey_id === editing.id) : undefined;
    return (
      <Editor
        key={editing.key}
        agentId={agentId}
        domains={domains}
        journey={journey}
        taken={journeys.map((j) => j.journey_id)}
        onBack={() => setEditing(null)}
        onSaved={(j) => (onChange([...journeys.filter((x) => x.journey_id !== j.journey_id), j]), setEditing({ key: editing.key, id: j.journey_id }))}
        onDeleted={() => (onChange(journeys.filter((x) => x.journey_id !== editing.id)), setEditing(null))}
      />
    );
  }

  const open = (id: string | null) => setEditing({ key: Date.now(), id });
  return (
    <>
      <div className="walk-top">
        <p className="lead">Each walkthrough guides a visitor through one task on your site. The agent offers it when a question matches.</p>
        <button className="primary" onClick={() => open(null)}>New walkthrough</button>
      </div>
      {!journeys.length ? (
        <div className="empty">
          <h2>No walkthroughs yet</h2>
          <p>Create one by clicking through your site in a browser shown right here.</p>
        </div>
      ) : (
        <ul className="walk-cards" aria-label="Walkthroughs">
          {journeys.map((j) => (
            <li key={j.journey_id}>
              <button onClick={() => open(j.journey_id)}>
                <span className="walk-title">{j.title}</span>
                <span className="muted">{j.steps.length} {j.steps.length === 1 ? 'step' : 'steps'} · version {j.version}</span>
                {j.intents.length > 0 && <span className="chips">{j.intents.slice(0, 4).map((i) => <span key={i} className="chip">{i}</span>)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Editor({ agentId, domains, journey, taken, onBack, onSaved, onDeleted }: {
  agentId: string;
  domains: string[];
  journey?: JourneyVersion;
  taken: string[];
  onBack: () => void;
  onSaved: (j: JourneyVersion) => void;
  onDeleted: () => void;
}) {
  const blank: JourneyVersion = { journey_id: '', version: 1, title: '', description: '', intents: [], locale: 'en', start_url: `https://${domains[0]}/`, steps: [] };
  const [saved, setSaved] = useState(journey ?? null);
  // Older walkthroughs have no start page; testing needs one.
  const [draft, setDraft] = useState<JourneyVersion>(journey ? { ...journey, start_url: journey.start_url ?? blank.start_url } : blank);
  const [session, setSession] = useState<(Session & { journeyId: string }) | null>(null);
  const [browserState, setBrowserState] = useState<BrowserState | 'off' | 'opening'>('off');
  const [notice, setNotice] = useState('');
  const [shots, setShots] = useState<Record<string, Shot>>({});
  const [test, setTest] = useState<{ key: string; passed: boolean; results: Record<string, StepResult> } | null>(null);
  const [status, setStatus] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [enlarged, setEnlarged] = useState<string | null>(null);

  const id = saved?.journey_id ?? session?.journeyId ?? slug(draft.title);
  const full: JourneyVersion = { ...draft, journey_id: id, intents: draft.intents.map((i) => i.trim()).filter(Boolean) };
  const key = replayKey(full);
  const dirty = !saved || JSON.stringify(full) !== JSON.stringify(saved);
  const needsTest = !saved || replayKey(saved) !== key;
  const tested = test?.key === key && test.passed;

  useEffect(() => {
    if (journey) api.screenshots(agentId, journey.journey_id).then(setShots, () => {});
  }, [agentId, journey?.journey_id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sandbox's recorded steps, merged into the draft: new ones are appended, ones undone in the page are removed.
  const recorded = useRef<{ steps: string[]; ids: string[] }>({ steps: [], ids: [] });
  const onSteps = (steps: Step[]) => {
    const prev = recorded.current;
    const now = steps.map((s) => JSON.stringify(s));
    let same = 0;
    while (same < prev.steps.length && same < now.length && prev.steps[same] === now[same]) same++;
    const dropped = new Set(prev.ids.slice(same));
    const added = steps.slice(same).map((s) => ({ ...s, id: `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}` }));
    recorded.current = { steps: now, ids: [...prev.ids.slice(0, same), ...added.map((s) => s.id)] };
    if (dropped.size || added.length) setDraft((d) => ({ ...d, steps: [...d.steps.filter((s) => !dropped.has(s.id)), ...added] }));
  };

  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => () => void (sessionRef.current && api.closeSandbox(sessionRef.current.id).catch(() => {})), []);

  const openBrowser = async () => {
    if (!id) return setNotice('Give the walkthrough a title first; its id comes from the title.');
    if (!saved && taken.includes(id)) return setNotice(`A walkthrough called “${id}” exists already. Choose another title.`);
    setNotice('');
    setBrowserState('opening');
    try {
      const s = await api.startSandbox({ agent_id: agentId, journey_id: id, start_url: (draft.start_url ?? '').trim() });
      recorded.current = { steps: [], ids: [] };
      setSession({ id: s.id, ...s.viewport, journeyId: id });
    } catch (err) {
      setNotice((err as Error).message);
      setBrowserState('off');
    }
  };

  const runTest = async () => {
    if (!session || !full.steps.length) return;
    setNotice('');
    try {
      const r = await api.replaySandbox(session.id, full);
      setShots((s) => ({ ...s, ...r.shots }));
      setTest({ key, passed: r.passed, results: Object.fromEntries(r.results.map((x) => [x.id, x])) });
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  const save = () => {
    setStatus({ busy: true });
    api.saveJourney(agentId, full).then(
      (j) => (setSaved(j), setDraft(j), setStatus({ done: true }), onSaved(j)),
      (e: Error) => setStatus({ error: e.message }),
    );
  };
  const remove = () => api.deleteJourney(agentId, id).then(onDeleted, (e: Error) => setStatus({ error: e.message }));

  const setStep = (sid: string, patch: Partial<Step>) => setDraft({ ...draft, steps: draft.steps.map((s) => (s.id === sid ? { ...s, ...patch } : s)) });
  const move = (i: number, by: number) => {
    const steps = [...draft.steps];
    [steps[i], steps[i + by]] = [steps[i + by], steps[i]];
    setDraft({ ...draft, steps });
  };

  const saveBlocker = !draft.title.trim() ? 'Give it a title.' : !draft.steps.length ? 'Record at least one step.' : needsTest && !tested ? 'Test it in the browser before saving: new or changed steps must play cleanly.' : '';
  const live = browserState === 'recording';

  return (
    <div className="studio">
      <section className="studio-steps" aria-label="Walkthrough">
        <button className="link back" onClick={onBack}>← All walkthroughs</button>
        <label htmlFor="walk-title">Title</label>
        <input id="walk-title" className="title-input" value={draft.title} placeholder="How to contact Vaibhav" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        {!saved && id && <p className="hint">Its id will be <code>{id}</code>.</p>}
        <label htmlFor="walk-desc">Description</label>
        <textarea id="walk-desc" rows={2} value={draft.description} placeholder="What this walkthrough shows, for the agent." onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        <Chips label="What visitors might ask" values={draft.intents} onChange={(intents) => setDraft({ ...draft, intents })} />
        <label htmlFor="walk-start">Start page</label>
        <input id="walk-start" value={draft.start_url ?? ''} onChange={(e) => setDraft({ ...draft, start_url: e.target.value })} />
        <p className="hint">Testing starts here. Must be on {domains.join(' or ')}.</p>

        <h2 className="steps-head">Steps <span className="count">{draft.steps.length}</span></h2>
        {!draft.steps.length && <p className="muted">No steps yet. Open the browser, press Record, and click through the task the way a visitor would.</p>}
        <ol className="step-cards">
          {draft.steps.map((step, i) => {
            const r = test?.key === key ? test.results[step.id] : undefined;
            const shot = shots[step.id];
            return (
              <li key={step.id} className={step.destructive ? 'step-card risky' : 'step-card'}>
                <div className="step-top">
                  <span className="stop-n" aria-hidden="true">{i + 1}</span>
                  <span className="step-action">{ACTION[step.type]}</span>
                  <span className="step-target" title={step.selector || step.url}>{target(step)}</span>
                  <span className="step-tools">
                    <button className="ghost small" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                    <button className="ghost small" aria-label={`Move step ${i + 1} down`} disabled={i === draft.steps.length - 1} onClick={() => move(i, 1)}>↓</button>
                    <button className="ghost small" aria-label={`Remove step ${i + 1}`} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((s) => s.id !== step.id) })}>✕</button>
                  </span>
                </div>
                <div className="step-main">
                  <div className="step-text">
                    <label className="visually-hidden" htmlFor={`n-${step.id}`}>What the bubble says in step {i + 1}</label>
                    <textarea id={`n-${step.id}`} rows={2} value={step.narration} onChange={(e) => setStep(step.id, { narration: e.target.value })} />
                    <div className="step-opts">
                      <label className="check">
                        <input type="checkbox" checked={step.on_fail === 'stop'} onChange={(e) => setStep(step.id, { on_fail: e.target.checked ? 'stop' : 'continue' })} />
                        Stops if it fails
                      </label>
                      <label className="check">
                        <input type="checkbox" checked={step.destructive} onChange={(e) => setStep(step.id, { destructive: e.target.checked })} />
                        Only the visitor does this
                      </label>
                    </div>
                    {r && <span className={r.ok ? 'pass' : 'fail'}>{r.ok ? (r.matched === 'main' ? 'Found' : `Found with backup (${r.matched})`) : `Failed: ${r.note ?? 'not found'}`}{r.ok && step.destructive ? ', not clicked' : ''}</span>}
                  </div>
                  {shot && (
                    <button className="shot" aria-label={`Screenshot of step ${i + 1}`} aria-expanded={enlarged === step.id} onClick={() => setEnlarged(enlarged === step.id ? null : step.id)}>
                      <ShotImage shot={shot} />
                    </button>
                  )}
                </div>
                {enlarged === step.id && shot && <div className="shot-large"><ShotImage shot={shot} /></div>}
              </li>
            );
          })}
        </ol>

        <div className="savebar sticky" aria-live="polite">
          {status.error ? (
            <p className="error">Not saved: {status.error}</p>
          ) : (
            <p className="muted">{saveBlocker && dirty ? saveBlocker : dirty ? 'Unsaved changes. Saving makes them live as a new version.' : status.done ? `Saved as version ${saved?.version}. It’s live now.` : `Version ${saved?.version}, live.`}</p>
          )}
          <div className="row">
            {saved && (confirmDelete ? (
              <>
                <button className="danger" onClick={remove}>Delete for good</button>
                <button className="ghost" onClick={() => setConfirmDelete(false)}>Keep it</button>
              </>
            ) : (
              <button className="danger-ghost" onClick={() => setConfirmDelete(true)}>Delete</button>
            ))}
            {saved && dirty && <button className="ghost" onClick={() => (setDraft(saved), setTest(null))}>Discard</button>}
            <button className="primary" disabled={!dirty || !!saveBlocker || status.busy} onClick={save}>{status.busy ? 'Saving…' : 'Save walkthrough'}</button>
          </div>
        </div>
      </section>

      <section className="studio-browser" aria-label="Browser">
        {session && browserState !== 'off' ? (
          <Browser
            session={session}
            onSteps={onSteps}
            onState={setBrowserState}
            onClosed={(reason) => (setSession(null), setBrowserState('off'), setNotice(reason))}
            actions={<button className="ghost small" disabled={!live || !full.steps.length} onClick={runTest}>{browserState === 'replaying' ? 'Testing…' : 'Test'}</button>}
          />
        ) : (
          <div className="browser-off">
            <h2>Your site, in a browser here</h2>
            <p>Browse to the right page, press <strong>Record</strong>, and click through the task. Each click becomes a step on the left. <strong>Test</strong> plays the steps back and takes a screenshot of each.</p>
            <p className="note">Use a test account if you need to log in. Typed values are never saved in the walkthrough, and form fields are blurred in screenshots.</p>
            <button className="primary" disabled={browserState === 'opening'} onClick={openBrowser}>{browserState === 'opening' ? 'Opening the browser…' : 'Open the browser'}</button>
          </div>
        )}
        {notice && <p className="error" role="alert">{notice}</p>}
        {test?.key === key && <p className={test.passed ? 'pass' : 'fail'}>{test.passed ? 'Every step played. You can save.' : 'A step failed. Fix it (record it again or remove it), then test again.'}</p>}
        {session && <button className="link" onClick={() => api.closeSandbox(session.id).catch(() => {})}>Close the browser</button>}
      </section>
    </div>
  );
}

/** The screenshot with the step's element outlined (the box is in sandbox viewport pixels, 1280×800). */
function ShotImage({ shot }: { shot: Shot }) {
  const b = shot.box;
  return (
    <span className="shot-img">
      <img src={`data:image/jpeg;base64,${shot.image}`} alt="" />
      {b && <span className="shot-box" style={{ left: `${(b.x / 1280) * 100}%`, top: `${(b.y / 800) * 100}%`, width: `${(b.width / 1280) * 100}%`, height: `${(b.height / 800) * 100}%` }} />}
    </span>
  );
}

function Chips({ label, values, onChange }: { label: string; values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const v = text.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setText('');
  };
  return (
    <>
      <label htmlFor="chips-input">{label}</label>
      <div className="chips-field">
        {values.map((v) => (
          <span key={v} className="chip">
            {v}
            <button aria-label={`Remove “${v}”`} onClick={() => onChange(values.filter((x) => x !== v))}>×</button>
          </span>
        ))}
        <input
          id="chips-input"
          value={text}
          placeholder={values.length ? 'Add…' : 'contact, email, get in touch'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') (e.preventDefault(), add());
            else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
          }}
          onBlur={add}
        />
      </div>
      <p className="hint">Press Enter after each. The agent offers this walkthrough when a question matches.</p>
    </>
  );
}
