// Chat sessions and daily token use. Postgres when DATABASE_URL is set (survives redeploys), memory otherwise (tests, local dev).
import pg from 'pg';
import type { Turn } from './chat.ts';

export interface Session {
  agentId: string;
  origin: string;
  expiresAt: number;
  turns: Turn[];
}

export interface Store {
  /** False when the store is full. */
  createSession(token: string, session: Session): Promise<boolean>;
  /** Undefined when missing or expired. */
  getSession(token: string, now: number): Promise<Session | undefined>;
  /** Marks the session busy and extends it; false if a reply is already running. */
  lockSession(token: string, expiresAt: number): Promise<boolean>;
  /** Clears busy, and saves the new turn when there is one. */
  unlockSession(token: string, turn?: Turn): Promise<void>;
  tokensUsed(agentId: string, day: string): Promise<number>;
  addTokens(agentId: string, day: string, tokens: number): Promise<void>;
  close(): Promise<void>;
}

const MAX_MEMORY_SESSIONS = 10_000;

export function memoryStore(now = Date.now): Store {
  const sessions = new Map<string, Session & { busy: boolean }>();
  const daily = new Map<string, number>();
  return {
    async createSession(token, session) {
      for (const [k, s] of sessions) if (s.expiresAt <= now() && !s.busy) sessions.delete(k);
      if (sessions.size >= MAX_MEMORY_SESSIONS) return false;
      sessions.set(token, { ...session, busy: false });
      return true;
    },
    async getSession(token, t) {
      const s = sessions.get(token);
      // A copy, like a database read.
      return s && s.expiresAt > t ? { agentId: s.agentId, origin: s.origin, expiresAt: s.expiresAt, turns: [...s.turns] } : undefined;
    },
    async lockSession(token, expiresAt) {
      const s = sessions.get(token);
      if (!s || s.busy) return false;
      s.busy = true;
      s.expiresAt = expiresAt;
      return true;
    },
    async unlockSession(token, turn) {
      const s = sessions.get(token);
      if (!s) return;
      s.busy = false;
      if (turn) s.turns.push(turn);
    },
    async tokensUsed(agentId, day) {
      return daily.get(`${agentId}:${day}`) ?? 0;
    },
    async addTokens(agentId, day, tokens) {
      daily.set(`${agentId}:${day}`, (daily.get(`${agentId}:${day}`) ?? 0) + tokens);
    },
    async close() {},
  };
}

// A crashed reply leaves busy set; after this long the lock is treated as stale.
const LOCK_STALE = "interval '2 minutes'";

export function postgresStore(connectionString: string): Store {
  // Long-running server: one pool, reused (Neon guidance for node-postgres). Pooled URL for app traffic.
  const pool = new pg.Pool({ connectionString, max: 5 });
  return {
    async createSession(token, s) {
      // shortcut: expired rows are cleared on each new chat; move to a scheduled job if traffic grows
      await pool.query('DELETE FROM chat_sessions WHERE expires_at < now() - interval \'1 day\'');
      await pool.query('INSERT INTO chat_sessions (token, agent_id, origin, expires_at, turns) VALUES ($1, $2, $3, $4, $5)', [
        token, s.agentId, s.origin, new Date(s.expiresAt), JSON.stringify(s.turns),
      ]);
      return true;
    },
    async getSession(token, t) {
      const { rows } = await pool.query('SELECT agent_id, origin, expires_at, turns FROM chat_sessions WHERE token = $1 AND expires_at > $2', [token, new Date(t)]);
      const r = rows[0];
      return r && { agentId: r.agent_id, origin: r.origin, expiresAt: r.expires_at.getTime(), turns: r.turns };
    },
    async lockSession(token, expiresAt) {
      const { rowCount } = await pool.query(
        `UPDATE chat_sessions SET locked_at = now(), expires_at = $2 WHERE token = $1 AND (locked_at IS NULL OR locked_at < now() - ${LOCK_STALE})`,
        [token, new Date(expiresAt)],
      );
      return rowCount === 1;
    },
    async unlockSession(token, turn) {
      await pool.query(
        turn ? 'UPDATE chat_sessions SET locked_at = NULL, turns = turns || jsonb_build_array($2::jsonb) WHERE token = $1' : 'UPDATE chat_sessions SET locked_at = NULL WHERE token = $1',
        turn ? [token, JSON.stringify(turn)] : [token],
      );
    },
    async tokensUsed(agentId, day) {
      const { rows } = await pool.query('SELECT tokens FROM daily_tokens WHERE agent_id = $1 AND day = $2', [agentId, day]);
      return rows[0] ? Number(rows[0].tokens) : 0;
    },
    async addTokens(agentId, day, tokens) {
      await pool.query(
        'INSERT INTO daily_tokens (agent_id, day, tokens) VALUES ($1, $2, $3) ON CONFLICT (agent_id, day) DO UPDATE SET tokens = daily_tokens.tokens + EXCLUDED.tokens',
        [agentId, day, tokens],
      );
    },
    close: () => pool.end(),
  };
}
