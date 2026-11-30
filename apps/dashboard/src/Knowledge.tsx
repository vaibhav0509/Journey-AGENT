// Knowledge: what the agent can answer from besides its instructions (plan 5.6). Text, files and web pages are split
// into passages and searched for each question; replies cite the sources they used.
import { useEffect, useState, type FormEvent } from 'react';
import { api, type KnowledgeSource, type NewKnowledge } from './api.ts';

type Kind = NewKnowledge['kind'];
const KINDS: [Kind, string][] = [['text', 'Text'], ['file', 'File'], ['url', 'Web page']];
const KIND_LABEL: Record<Kind, string> = { text: 'Text', file: 'File', url: 'Web page' };
const MAX_FILE_BYTES = 5 * 1024 * 1024; // same as the server (apps/server/src/server.ts)

const when = (t: number) => new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** The file as base64, without the data: URL prefix. */
const base64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('The file could not be read'));
    reader.readAsDataURL(file);
  });

export function Knowledge({ agentId }: { agentId: string }) {
  const [state, setState] = useState<{ enabled: boolean; sources: KnowledgeSource[] } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [kind, setKind] = useState<Kind>('text');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    api.knowledge(agentId).then(setState, (e: Error) => setLoadError(e.message));
  }, [agentId]);

  if (loadError) return <p className="error" role="alert">Couldn’t load the knowledge: {loadError}</p>;
  if (!state) return <p className="muted">Loading…</p>;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setAdded('');
    let source: NewKnowledge;
    if (kind === 'text') {
      if (!title.trim() || !text.trim()) return setError('Add a title and some text.');
      source = { kind, title, text };
    } else if (kind === 'url') {
      if (!url.trim()) return setError('Enter the page’s address.');
      source = { kind, url };
    } else {
      if (!file) return setError('Choose a file.');
      if (file.size > MAX_FILE_BYTES) return setError('Files can be 5 MB at most.');
      source = { kind, name: file.name, data: await base64(file) };
    }
    setBusy(true);
    try {
      const saved = await api.addKnowledge(agentId, source);
      setState((s) => s && { ...s, sources: [saved, ...s.sources] });
      setAdded(`Added “${saved.title}” as ${saved.chunks} ${saved.chunks === 1 ? 'passage' : 'passages'}. The agent uses it from the next message.`);
      setTitle('');
      setText('');
      setUrl('');
      setFile(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = (id: string) =>
    api.deleteKnowledge(agentId, id).then(
      () => (setState((s) => s && { ...s, sources: s.sources.filter((x) => x.id !== id) }), setConfirming(null)),
      (e: Error) => setError(e.message),
    );

  const passages = state.sources.reduce((n, s) => n + s.chunks, 0);
  return (
    <>
      <p className="lead">
        Facts the agent can answer from, besides its instructions: help articles, FAQs, product docs. Each question searches them,
        and replies name the sources they used.
      </p>
      {!state.enabled && (
        <p className="error" role="alert">Knowledge is off on this server. Set <code>EMBEDDING_MODEL</code> (for example <code>openai/text-embedding-3-small</code>) and restart it.</p>
      )}

      <form className="knowledge-add" onSubmit={add}>
        <div className="segmented" role="group" aria-label="What to add">
          {KINDS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={k === kind} onClick={() => (setKind(k), setError(''))}>{label}</button>
          ))}
        </div>
        {kind === 'text' && (
          <>
            <label htmlFor="kn-title">Title</label>
            <input id="kn-title" value={title} maxLength={200} placeholder="Shipping and returns" onChange={(e) => setTitle(e.target.value)} />
            <label htmlFor="kn-text">Text</label>
            <textarea id="kn-text" className="code" value={text} placeholder="Paste text or Markdown" onChange={(e) => setText(e.target.value)} />
          </>
        )}
        {kind === 'file' && (
          <>
            <label htmlFor="kn-file">File</label>
            <input id="kn-file" type="file" accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <p className="hint">PDF, TXT or Markdown, up to 5 MB. Scanned PDFs have no text to read.</p>
          </>
        )}
        {kind === 'url' && (
          <>
            <label htmlFor="kn-url">Page address</label>
            <input id="kn-url" type="url" value={url} placeholder="https://www.example.com/faq" onChange={(e) => setUrl(e.target.value)} />
            <p className="hint">Adds this one page’s text as it is now. Add it again after the page changes.</p>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {added && <p className="muted" role="status">{added}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !state.enabled}>{busy ? 'Adding…' : 'Add to knowledge'}</button>
        </div>
      </form>

      <h2 className="steps-head">Sources <span className="count">{state.sources.length}</span></h2>
      {!state.sources.length ? (
        <p className="muted">Nothing yet. Until you add something, the agent answers from its instructions only.</p>
      ) : (
        <>
          <p className="hint">{passages.toLocaleString()} of 2,000 passages used.</p>
          <ul className="knowledge-list" aria-label="Sources">
            {state.sources.map((s) => (
              <li key={s.id}>
                <div>
                  <span className="walk-title">{s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> : s.title}</span>
                  <span className="muted"> {KIND_LABEL[s.kind]} · {s.chunks} {s.chunks === 1 ? 'passage' : 'passages'} · added {when(s.createdAt)}</span>
                </div>
                {confirming === s.id ? (
                  <div className="row">
                    <button className="danger small" onClick={() => remove(s.id)}>Delete for good</button>
                    <button className="ghost small" onClick={() => setConfirming(null)}>Keep</button>
                  </div>
                ) : (
                  <button className="danger-ghost small" aria-label={`Delete ${s.title}`} onClick={() => setConfirming(s.id)}>Delete</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
