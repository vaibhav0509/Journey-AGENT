-- Chat state that must survive a redeploy (plan Phase 1). Agents and journeys stay in files for now.
CREATE TABLE chat_sessions (
  token      text PRIMARY KEY,
  agent_id   text NOT NULL,
  origin     text NOT NULL,
  expires_at timestamptz NOT NULL,
  locked_at  timestamptz,
  turns      jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX chat_sessions_expires_at ON chat_sessions (expires_at);

CREATE TABLE daily_tokens (
  agent_id text NOT NULL,
  day      date NOT NULL,
  tokens   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, day)
);
