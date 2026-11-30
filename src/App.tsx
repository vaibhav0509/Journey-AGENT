// Shell: sign-in, agent rail, and a tiny path router (/dashboard/agents/<id>/<tab>).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, login, type AgentSummary } from './api.ts';
import { AgentPage, type Tab } from './AgentPage.tsx';

interface Route {
  agentId?: string;
  tab: Tab;
  creating: boolean;
}

const TABS: Tab[] = ['monitor', 'instructions', 'knowledge', 'walkthroughs', 'conversation', 'capabilities', 'chat', 'design', 'settings', 'embed'];

function parseRoute(): Route {
  const [, , id, tab] = location.pathname.replace(/\/+$/, '').split('/').slice(1);
  if (id === 'new') return { tab: 'instructions', creating: true };
  return { agentId: id ? decodeURIComponent(id) : undefined, tab: TABS.includes(tab as Tab) ? (tab as Tab) : 'instructions', creating: false };
}

function go(path: string) {
  history.pushState(null, '', `/dashboard${path}`);
  dispatchEvent(new PopStateEvent('popstate'));
}

type Me = Awaited<ReturnType<typeof api.me>>;

export function App() {
  // undefined: still checking the session cookie; null: signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const check = useCallback(() => api.me().then(setMe, () => setMe(null)), []);
  useEffect(() => void check(), [check]);
  if (me === undefined) return null;
  if (!me) return <SignIn onSignedIn={check} />;
  return <Shell me={me} onMe={check} onLock={() => login.signOut().finally(() => setMe(null))} />;
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(() => (new URLSearchParams(location.search).get('error') ? 'Google sign-in didn’t finish. Try again, or use your email.' : ''));
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => void api.authOptions().then((o) => setGoogle(o.google), () => {}), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await (creating ? login.signUp(name.trim() || email.split('@')[0], email.trim(), password) : login.signIn(email.trim(), password));
      onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'That email and password don’t match an account.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="gate">
      <form onSubmit={submit} className="gate-form">
        <h1 className="wordmark">Journey Agent</h1>
        <p>{creating ? 'Create an account. You get your own workspace for your agents.' : 'Sign in to manage your agents.'}</p>
        {google && (
          <>
            <button type="button" className="google" onClick={() => login.google().catch((err: Error) => setError(err.message))}>
              <svg viewBox="0 0 18 18" aria-hidden="true" width="18" height="18"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>
              Continue with Google
            </button>
            <p className="or"><span>or with email</span></p>
          </>
        )}
        {creating && (
          <>
            <label htmlFor="name">Your name</label>
            <input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </>
        )}
        <label htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={!google} />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete={creating ? 'new-password' : 'current-password'} minLength={creating ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required />
        {creating && <p className="hint">At least 10 characters. There’s no password reset yet, so keep it somewhere safe.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'One moment…' : creating ? 'Create account' : 'Sign in'}</button>
        <button type="button" className="link" onClick={() => (setCreating(!creating), setError(''))}>
          {creating ? 'I already have an account' : 'Create an account'}
        </button>
      </form>
    </main>
  );
}

/** Agents from before login belong to nobody; whoever knows the server's old ADMIN_TOKEN can move them into their workspace. */
function Claim({ count, onClaimed }: { count: number; onClaimed: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const claim = (e: FormEvent) => {
    e.preventDefault();
    api.claim(value.trim()).then(onClaimed, (err: Error) => setError(err.message));
  };
  return (
    <form className="claim" onSubmit={claim}>
      <p><strong>{count} {count === 1 ? 'agent was' : 'agents were'} made before sign-in existed.</strong> Paste the server’s <code>ADMIN_TOKEN</code> to move {count === 1 ? 'it' : 'them'} into your workspace.</p>
      <div className="row">
        <label htmlFor="claim-token" className="visually-hidden">Admin token</label>
        <input id="claim-token" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Admin token" />
        <button className="primary" disabled={!value.trim()}>Claim</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

function Shell({ me, onMe, onLock }: { me: Me; onMe: () => void; onLock: () => void }) {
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
        <div className="account">
          <span className="muted" title={me.email}>{me.name || me.email}</span>
          <button className="link" onClick={onLock}>Sign out</button>
        </div>
      </nav>
      <main className="pane">
        {error && <p className="error" role="alert">Couldn’t load agents: {error}</p>}
        {me.unclaimed > 0 && <Claim count={me.unclaimed} onClaimed={() => (onMe(), refresh())} />}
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
