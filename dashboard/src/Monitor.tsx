// Monitor: the visitors' chats, newest first, with how far they got in each walkthrough (plan Phase 3 telemetry).
import { useEffect, useState } from 'react';
import type { JourneyVersion } from '@journey-agent/step-format';
import { api, type ChatRecord } from './api.ts';

const STATUS: Record<ChatRecord['progress'][string]['status'], string> = {
  started: 'Started', step: 'In progress', done: 'Completed', stopped: 'Stopped', failed: 'Step not found',
};

/** Walkthroughs the agent offered in this chat (run_journey calls), in order. */
function offered(chat: ChatRecord): string[] {
  return chat.turns.flat().flatMap((m) => m.tool_calls ?? []).map((c) => {
    try {
      return String(JSON.parse(c.function.arguments).journey_id);
    } catch {
      return '';
    }
  }).filter(Boolean);
}

const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Monitor({ agentId, journeys }: { agentId: string; journeys: JourneyVersion[] }) {
  const [chats, setChats] = useState<ChatRecord[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const load = () => api.chats(agentId).then((c) => (setChats(c), setError('')), (e: Error) => setError(e.message));
  useEffect(() => void load(), [agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = (id: string) => journeys.find((j) => j.journey_id === id)?.title ?? id;
  if (error) return <p className="error" role="alert">Couldn’t load the chats: {error}</p>;
  if (!chats) return <p className="muted">Loading…</p>;

  const selected = chats.find((c) => c.id === open);
  return (
    <>
      <div className="row spread">
        <p className="lead">Chats from your site in the last 30 days, newest first. Walkthrough progress shows once a visitor who chatted starts one.</p>
        <button className="ghost" onClick={load}>Refresh</button>
      </div>
      {!chats.length && <p className="muted">No chats yet. They show up here once a visitor sends a message.</p>}
      {!!chats.length && (
        <div className="monitor">
          <table>
            <thead>
              <tr><th>Started</th><th>Status</th><th>Messages</th><th>Walkthroughs</th></tr>
            </thead>
            <tbody>
              {chats.map((c) => {
                const ids = [...new Set([...offered(c), ...Object.keys(c.progress)])];
                return (
                  <tr key={c.id} className={c.id === open ? 'on' : ''} onClick={() => setOpen(c.id)}>
                    <td><button className="link" onClick={() => setOpen(c.id)}>{when(c.createdAt)}</button></td>
                    <td>{c.expiresAt > Date.now() ? <span className="pill live">Active</span> : <span className="pill">Ended</span>}</td>
                    <td>{c.turns.length}</td>
                    <td>
                      {!ids.length && <span className="muted">None</span>}
                      {ids.map((id) => {
                        const p = c.progress[id];
                        return <div key={id}>{title(id)} <span className="muted">· {p ? `${STATUS[p.status]}, ${p.step} of ${p.total}` : 'Offered'}</span></div>;
                      })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {selected && (
            <aside className="transcript" aria-label="Conversation">
              <div className="row spread">
                <p className="label">{when(selected.createdAt)} · {selected.origin}</p>
                <button className="ghost small" onClick={() => setOpen(null)}>Close</button>
              </div>
              <div className="chat">
                {selected.turns.flat().filter((m) => m.role === 'user' || m.role === 'assistant').map((m, i) => (
                  <div key={i} className={`bubble ${m.role === 'user' ? 'user' : 'assistant'}`}>
                    {m.content && <p>{m.content}</p>}
                    {m.tool_calls?.length ? <p className="offer">Offered the walkthrough <strong>{title(offered({ ...selected, turns: [[m]] })[0] ?? '')}</strong></p> : null}
                  </div>
                ))}
              </div>
            </aside>
          )}
        </div>
      )}
    </>
  );
}
