// Agents, journeys, chat sessions and daily token use. Postgres when DATABASE_URL is set (survives redeploys), memory otherwise (tests, local dev).
import pg from 'pg';
import { parseJourney, type JourneyVersion } from '@journey-agent/step-format';
import { agentSettings, parseAgent, type Agent } from './agents.ts';
import type { Turn } from './chat.ts';
import { cosine, rrf, searchWords } from './knowledge.ts';

export interface Session {
  agentId: string;
  origin: string;
  expiresAt: number;
  turns: Turn[];
}

/** How far a visitor got in one walkthrough, reported by the widget. */
export interface Progress {
  status: 'started' | 'step' | 'done' | 'stopped' | 'failed';
  step: number;
  total: number;
  at: number;
}

/** A chat as the dashboard's Monitor sees it: no token, a public id instead. */
export interface ChatSummary {
  id: string;
  origin: string;
  createdAt: number;
  expiresAt: number;
  turns: Turn[];
  progress: Record<string, Progress>;
}

/** A masked step screenshot (base64 JPEG of the sandbox viewport) and where the step's element was. */
export interface Shot {
  image: string;
  box: { x: number; y: number; width: number; height: number } | null;
}

/** One item in an agent's knowledge base (knowledge.ts). */
export interface KnowledgeSource {
  id: string;
  title: string;
  kind: 'text' | 'file' | 'url';
  url: string | null;
  chars: number;
  chunks: number;
  /** The embedding model its vectors came from. */
  model: string;
  createdAt: number;
}

/** A chunk found for a question, with where it came from. */
export interface Passage {
  sourceId: string;
  title: string;
  url: string | null;
  text: string;
}

const SEARCH_DEPTH = 20; // candidates from each half of the hybrid search before fusion

export interface Store {
  /** False when the store is full. */
  createSession(token: string, session: Session): Promise<boolean>;
  /** Undefined when missing or expired. */
  getSession(token: string, now: number): Promise<Session | undefined>;
  /** Marks the session busy and extends it; false if a reply is already running. */
  lockSession(token: string, expiresAt: number): Promise<boolean>;
  /** Clears busy, and saves the new turn when there is one. */
  unlockSession(token: string, turn?: Turn): Promise<void>;
  /** Records walkthrough progress on the chat; the latest event per walkthrough wins. */
  saveProgress(token: string, journeyId: string, progress: Progress): Promise<void>;
  /** Newest first, for the Monitor tab. */
  listChats(agentId: string, limit: number): Promise<ChatSummary[]>;
  tokensUsed(agentId: string, day: string): Promise<number>;
  addTokens(agentId: string, day: string, tokens: number): Promise<void>;
  /** Adds agents and journeys the store doesn't have yet; never overwrites (the dashboard owns them once stored). */
  seedAgents(agents: Map<string, Agent>): Promise<void>;
  loadAgents(): Promise<Map<string, Agent>>;
  /** Settings and owner; journeys are saved one by one. */
  saveAgent(agent: Agent): Promise<void>;
  /** A new workspace with the user as its owner (called once, at sign-up). */
  createWorkspace(userId: string, name: string): Promise<string>;
  /** The user's workspace; undefined if they have none. */
  workspaceOf(userId: string): Promise<string | undefined>;
  saveJourney(agentId: string, journey: JourneyVersion): Promise<void>;
  deleteJourney(agentId: string, journeyId: string): Promise<void>;
  /** Replaces a journey's screenshots, by step key. */
  saveScreenshots(agentId: string, journeyId: string, shots: Record<string, Shot>): Promise<void>;
  getScreenshots(agentId: string, journeyId: string): Promise<Record<string, Shot>>;
  addKnowledge(agentId: string, source: Omit<KnowledgeSource, 'id' | 'chunks' | 'createdAt'>, chunks: { text: string; embedding: number[] }[]): Promise<KnowledgeSource>;
  /** Newest first. */
  listKnowledge(agentId: string): Promise<KnowledgeSource[]>;
  /** False when the agent has no such source. */
  deleteKnowledge(agentId: string, sourceId: string): Promise<boolean>;
  /** Hybrid search over the agent's chunks embedded with `model`: vector similarity and keywords, merged by rank. */
  searchKnowledge(agentId: string, model: string, question: string, embedding: number[], limit: number): Promise<Passage[]>;
  close(): Promise<void>;
}

const MAX_MEMORY_SESSIONS = 10_000;
// shortcut: chats are kept 30 days for the Monitor tab, then deleted; make it a per-agent setting with the retention rule (plan 10)
const KEEP_CHATS_MS = 30 * 24 * 3600_000;

export function memoryStore(now = Date.now): Store {
  const sessions = new Map<string, Session & { busy: boolean; id: string; createdAt: number; progress: Record<string, Progress> }>();
  const daily = new Map<string, number>();
  const agents = new Map<string, Agent>();
  const shots = new Map<string, Record<string, Shot>>();
  const members = new Map<string, string>(); // user id → workspace id
  const knowledge = new Map<string, { source: KnowledgeSource; chunks: { text: string; embedding: number[] }[] }[]>(); // agent id → newest first
  return {
    async createSession(token, session) {
      // Old chats go after KEEP_CHATS_MS, or as soon as they are over when memory is full.
      for (const [k, s] of sessions) if (s.expiresAt <= now() - (sessions.size >= MAX_MEMORY_SESSIONS ? 0 : KEEP_CHATS_MS) && !s.busy) sessions.delete(k);
      if (sessions.size >= MAX_MEMORY_SESSIONS) return false;
      sessions.set(token, { ...session, busy: false, id: crypto.randomUUID(), createdAt: now(), progress: {} });
      return true;
    },
    async saveProgress(token, journeyId, progress) {
      const s = sessions.get(token);
      if (s) s.progress[journeyId] = progress;
    },
    async listChats(agentId, limit) {
      return [...sessions.values()].filter((s) => s.agentId === agentId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
        .map((s) => ({ id: s.id, origin: s.origin, createdAt: s.createdAt, expiresAt: s.expiresAt, turns: [...s.turns], progress: { ...s.progress } }));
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
    async seedAgents(seed) {
      for (const [id, a] of seed) {
        const stored = agents.get(id);
        if (!stored) agents.set(id, { ...a, journeys: new Map(a.journeys) });
        // A new walkthrough id is added; a file with a higher version replaces the stored one (a deploy can ship a fix).
        else for (const [jid, j] of a.journeys) if (j.version > (stored.journeys.get(jid)?.version ?? 0)) stored.journeys.set(jid, j);
      }
    },
    async loadAgents() {
      return new Map([...agents].map(([id, a]) => [id, { ...a, journeys: new Map(a.journeys) }]));
    },
    async saveAgent(agent) {
      agents.set(agent.id, { ...agent, journeys: new Map(agents.get(agent.id)?.journeys) });
    },
    async createWorkspace(userId) {
      const id = crypto.randomUUID();
      members.set(userId, id);
      return id;
    },
    async workspaceOf(userId) {
      return members.get(userId);
    },
    async saveJourney(agentId, journey) {
      agents.get(agentId)?.journeys.set(journey.journey_id, journey);
    },
    async deleteJourney(agentId, journeyId) {
      agents.get(agentId)?.journeys.delete(journeyId);
      shots.delete(`${agentId}/${journeyId}`);
    },
    async saveScreenshots(agentId, journeyId, s) {
      shots.set(`${agentId}/${journeyId}`, s);
    },
    async getScreenshots(agentId, journeyId) {
      return shots.get(`${agentId}/${journeyId}`) ?? {};
    },
    async addKnowledge(agentId, s, chunks) {
      const source = { ...s, id: crypto.randomUUID(), chunks: chunks.length, createdAt: now() };
      knowledge.set(agentId, [{ source, chunks }, ...(knowledge.get(agentId) ?? [])]);
      return { ...source };
    },
    async listKnowledge(agentId) {
      return (knowledge.get(agentId) ?? []).map((k) => ({ ...k.source }));
    },
    async deleteKnowledge(agentId, sourceId) {
      const all = knowledge.get(agentId) ?? [];
      knowledge.set(agentId, all.filter((k) => k.source.id !== sourceId));
      return all.some((k) => k.source.id === sourceId);
    },
    async searchKnowledge(agentId, model, question, embedding, limit) {
      const chunks = (knowledge.get(agentId) ?? []).filter((k) => k.source.model === model)
        .flatMap(({ source, chunks }) => chunks.map((c) => ({ c, passage: { sourceId: source.id, title: source.title, url: source.url, text: c.text } })));
      const words = searchWords(question);
      const dense = [...chunks].sort((a, b) => cosine(b.c.embedding, embedding) - cosine(a.c.embedding, embedding)).slice(0, SEARCH_DEPTH);
      const hits = (x: (typeof chunks)[number]) => words.filter((w) => x.c.text.toLowerCase().includes(w)).length;
      const sparse = chunks.filter((x) => hits(x) > 0).sort((a, b) => hits(b) - hits(a)).slice(0, SEARCH_DEPTH);
      return rrf([dense, sparse]).slice(0, limit).map((x) => x.passage);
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
      await pool.query('DELETE FROM chat_sessions WHERE expires_at < $1', [new Date(Date.now() - KEEP_CHATS_MS)]);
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
    async saveProgress(token, journeyId, progress) {
      await pool.query('UPDATE chat_sessions SET progress = progress || jsonb_build_object($2::text, $3::jsonb) WHERE token = $1', [token, journeyId, JSON.stringify(progress)]);
    },
    async listChats(agentId, limit) {
      const { rows } = await pool.query(
        'SELECT id, origin, created_at, expires_at, turns, progress FROM chat_sessions WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2',
        [agentId, limit],
      );
      return rows.map((r) => ({ id: r.id, origin: r.origin, createdAt: r.created_at.getTime(), expiresAt: r.expires_at.getTime(), turns: r.turns, progress: r.progress }));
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
    async seedAgents(seed) {
      for (const [id, a] of seed) {
        await pool.query('INSERT INTO agents (id, settings) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, agentSettings(a)]);
        for (const j of a.journeys.values()) {
          // Same rule as the memory store: new ids are added, a higher file version replaces the stored one, anything else stays.
          await pool.query(
            `INSERT INTO journeys (agent_id, journey_id, body) VALUES ($1, $2, $3)
             ON CONFLICT (agent_id, journey_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
             WHERE (journeys.body->>'version')::int < (EXCLUDED.body->>'version')::int`,
            [id, j.journey_id, j],
          );
        }
      }
    },
    async loadAgents() {
      const agents = new Map<string, Agent>();
      // Re-validated: a bad row stops startup with its name, like a bad agent folder.
      for (const r of (await pool.query('SELECT id, settings, workspace_id FROM agents ORDER BY id')).rows) {
        agents.set(r.id, { ...parseAgent(r.id, r.settings), workspaceId: r.workspace_id });
      }
      for (const r of (await pool.query('SELECT agent_id, body FROM journeys ORDER BY agent_id, journey_id')).rows) {
        agents.get(r.agent_id)?.journeys.set(r.body.journey_id, parseJourney(r.body));
      }
      return agents;
    },
    async saveAgent(agent) {
      await pool.query(
        'INSERT INTO agents (id, settings, workspace_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, workspace_id = EXCLUDED.workspace_id, updated_at = now()',
        [agent.id, agentSettings(agent), agent.workspaceId],
      );
    },
    async createWorkspace(userId, name) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query('INSERT INTO workspaces (name) VALUES ($1) RETURNING id', [name]);
        await client.query('INSERT INTO workspace_members (workspace_id, user_id) VALUES ($1, $2)', [rows[0].id, userId]);
        await client.query('COMMIT');
        return rows[0].id;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async workspaceOf(userId) {
      const { rows } = await pool.query('SELECT workspace_id FROM workspace_members WHERE user_id = $1 LIMIT 1', [userId]);
      return rows[0]?.workspace_id;
    },
    async saveJourney(agentId, journey) {
      await pool.query(
        'INSERT INTO journeys (agent_id, journey_id, body) VALUES ($1, $2, $3) ON CONFLICT (agent_id, journey_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()',
        [agentId, journey.journey_id, journey],
      );
    },
    async deleteJourney(agentId, journeyId) {
      await pool.query('DELETE FROM journeys WHERE agent_id = $1 AND journey_id = $2', [agentId, journeyId]);
    },
    async saveScreenshots(agentId, journeyId, s) {
      await pool.query(
        'INSERT INTO journey_screenshots (agent_id, journey_id, shots) VALUES ($1, $2, $3) ON CONFLICT (agent_id, journey_id) DO UPDATE SET shots = EXCLUDED.shots, updated_at = now()',
        [agentId, journeyId, s],
      );
    },
    async getScreenshots(agentId, journeyId) {
      const { rows } = await pool.query('SELECT shots FROM journey_screenshots WHERE agent_id = $1 AND journey_id = $2', [agentId, journeyId]);
      return rows[0]?.shots ?? {};
    },
    async addKnowledge(agentId, s, chunks) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          'INSERT INTO knowledge_sources (agent_id, title, kind, url, chars, model) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at',
          [agentId, s.title, s.kind, s.url, s.chars, s.model],
        );
        // One statement for all chunks: unnest pairs the arrays row by row.
        await client.query(
          'INSERT INTO knowledge_chunks (source_id, agent_id, text, embedding) SELECT $1, $2, t, e::vector FROM unnest($3::text[], $4::text[]) AS x(t, e)',
          [rows[0].id, agentId, chunks.map((c) => c.text), chunks.map((c) => JSON.stringify(c.embedding))],
        );
        await client.query('COMMIT');
        return { ...s, id: rows[0].id, chunks: chunks.length, createdAt: rows[0].created_at.getTime() };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async listKnowledge(agentId) {
      const { rows } = await pool.query(
        `SELECT s.id, s.title, s.kind, s.url, s.chars, s.model, s.created_at, (SELECT count(*) FROM knowledge_chunks c WHERE c.source_id = s.id) AS chunks
         FROM knowledge_sources s WHERE s.agent_id = $1 ORDER BY s.created_at DESC`,
        [agentId],
      );
      return rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, url: r.url, chars: r.chars, model: r.model, chunks: Number(r.chunks), createdAt: r.created_at.getTime() }));
    },
    async deleteKnowledge(agentId, sourceId) {
      const { rowCount } = await pool.query('DELETE FROM knowledge_sources WHERE agent_id = $1 AND id::text = $2', [agentId, sourceId]);
      return rowCount === 1;
    },
    async searchKnowledge(agentId, model, question, embedding, limit) {
      // Words are letters and digits only, so joining them with | is a valid tsquery; stop words are dropped by Postgres.
      const query = searchWords(question).join(' | ');
      const { rows } = await pool.query(
        `WITH mine AS (
           SELECT c.id, c.embedding, c.tsv FROM knowledge_chunks c JOIN knowledge_sources s ON s.id = c.source_id WHERE c.agent_id = $1 AND s.model = $2
         ), dense AS (
           SELECT id, row_number() OVER (ORDER BY embedding <=> $3::vector) AS r FROM mine WHERE vector_dims(embedding) = vector_dims($3::vector)
           ORDER BY embedding <=> $3::vector LIMIT $5
         ), sparse AS (
           SELECT id, row_number() OVER (ORDER BY ts_rank(tsv, q) DESC) AS r FROM mine, to_tsquery('english', $4) q WHERE tsv @@ q
           ORDER BY ts_rank(tsv, q) DESC LIMIT $5
         ), fused AS (
           SELECT id, sum(1.0 / (60 + r)) AS score FROM (SELECT * FROM dense UNION ALL SELECT * FROM sparse) x GROUP BY id
         )
         SELECT s.id AS source_id, s.title, s.url, c.text FROM fused f JOIN knowledge_chunks c ON c.id = f.id JOIN knowledge_sources s ON s.id = c.source_id
         ORDER BY f.score DESC, c.id LIMIT $6`,
        [agentId, model, JSON.stringify(embedding), query, SEARCH_DEPTH, limit],
      );
      return rows.map((r) => ({ sourceId: r.source_id, title: r.title, url: r.url, text: r.text }));
    },
    close: () => pool.end(),
  };
}
