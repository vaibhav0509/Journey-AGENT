// Shell: token gate, agent rail, and a tiny path router (/dashboard/agents/<id>/<tab>).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, token, type AgentSummary } from './api.ts';
import { AgentPage, type Tab } from './AgentPage.tsx';

interface Route {
  agentId?: string;
  tab: Tab;
  creating: boolean;
}

const TABS: Tab[] = ['monitor', 'instructions', 'walkthroughs', 'conversation', 'capabilities', 'chat', 'design', 'settings', 'embed'];

function parseRoute(): Route {
  const [, , id, tab] = location.pathname.replace(/\/+$/, '').split('/').slice(1);
  if (id === 'new') return { tab: 'instructions', creating: true };
  return { agentId: id ? decodeURIComponent(id) : undefined, tab: TABS.includes(tab as Tab) ? (tab as Tab) : 'instructions', creating: false };
}

function go(path: string) {
  history.pushState(null, '', `/dashboard${path}`);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function App() {
  const [authed, setAuthed] = useState(() => !!token.get());
  if (!authed) return <Gate onUnlock={() => setAuthed(true)} />;
  return <Shell onLock={() => (token.set(''), setAuthed(false))} />;
}

function Gate({ onUnlock }: { onUnlock: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.check(value.trim());
      token.set(value.trim());
      onUnlock();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'That token doesn’t match ADMIN_TOKEN on the server.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="gate">
      <form onSubmit={submit} className="gate-form">
        <h1 className="wordmark">Journey Agent</h1>
        <p>Paste the admin token. It’s the <code>ADMIN_TOKEN</code> value set on the server, and it stays in this tab only.</p>
        <label htmlFor="token">Admin token</label>
        <input id="token" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={!value.trim() || busy}>{busy ? 'Checking…' : 'Open dashboard'}</button>
      </form>
    </main>
  );
}

function Shell({ onLock }: { onLock: () => void }) {
  const [route, setRoute] = useState(parseRoute);
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    api.agents().then(setAgents, (err: Error) => (err instanceof ApiError && err.status === 401 ? onLock() : setError(err.message)));
  }, [onLock]);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    addEventListener('popstate', onPop);
    refresh();
    return () => removeEventListener('popstate', onPop);
  }, [refresh]);

  // Open the first agent when none is chosen.
  useEffect(() => {
    if (agents?.length && !route.agentId && !route.creating) go(`/agents/${encodeURIComponent(agents[0].id)}`);
  }, [agents, route]);

  return (
    <div className="shell">
      <nav className="rail" aria-label="Agents">
        <span className="wordmark">Journey Agent</span>
        <ul>
          {agents?.map((a) => (
            <li key={a.id}>
              <a
                href={`/dashboard/agents/${encodeURIComponent(a.id)}`}
                aria-current={a.id === route.agentId ? 'page' : undefined}
                onClick={(e) => (e.preventDefault(), go(`/agents/${encodeURIComponent(a.id)}/${route.tab}`))}
              >
                <span className={a.enabled ? 'dot on' : 'dot'} aria-hidden="true" />
                <span className="rail-name">{a.name}</span>
                {!a.enabled && <span className="visually-hidden">(off)</span>}
              </a>
            </li>
          ))}
        </ul>
        <button className="ghost" onClick={() => go('/agents/new')}>New agent</button>
        <button className="link lock" onClick={onLock}>Lock dashboard</button>
      </nav>
      <main className="pane">
        {error && <p className="error" role="alert">Couldn’t load agents: {error}</p>}
        {route.creating ? (
          <NewAgent onCreated={(id) => (refresh(), go(`/agents/${encodeURIComponent(id)}`))} taken={agents?.map((a) => a.id) ?? []} />
        ) : route.agentId ? (
          <AgentPage
            key={route.agentId}
            agentId={route.agentId}
            tab={route.tab}
            onTab={(t) => go(`/agents/${encodeURIComponent(route.agentId!)}/${t}`)}
            onSaved={refresh}
          />
        ) : agents && !agents.length ? (
          <div className="empty">
            <h1>No agents yet</h1>
            <p>An agent answers visitors’ questions on your site and offers walkthroughs.</p>
            <button className="primary" onClick={() => go('/agents/new')}>Create your first agent</button>
          </div>
        ) : null}
      </main>
    </div>
  );
}

function NewAgent({ onCreated, taken }: { onCreated: (id: string) => void; taken: string[] }) {
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState('');
  const id = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return setError('Give the agent a name with at least one letter or digit.');
    if (!domain.trim()) return setError('Add the website it runs on, like www.example.com.');
    if (taken.includes(id)) return setError(`An agent called “${id}” already exists. Pick another name.`);
    try {
      const host = domain.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      await api.saveAgent(id, {
        name: name.trim(),
        enabled: true,
        allowed_domains: [host],
        system_md: `You help visitors of ${host}.\nAnswer briefly and in plain language. When a walkthrough fits the question, offer it.`,
        limits: {},
      });
      onCreated(id);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form className="narrow" onSubmit={submit}>
      <h1>New agent</h1>
      <label htmlFor="agent-name">Name visitors see</label>
      <input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Help for Acme" autoFocus />
      {id && <p className="hint">Its id will be <code>{id}</code>. The id goes in the embed snippet and can’t change later.</p>}
      <label htmlFor="agent-domain">Website it runs on</label>
      <input id="agent-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="www.example.com" />
      <p className="hint">Only pages on this hostname can use the agent. You can add more in Settings.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary">Create agent</button>
    </form>
  );
}
