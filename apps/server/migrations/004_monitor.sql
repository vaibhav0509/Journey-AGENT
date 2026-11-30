-- Monitor (plan Phase 3 telemetry): a public id for each chat (the token is a credential and never leaves the API),
-- when it started, and how far the visitor got in each walkthrough.
ALTER TABLE chat_sessions
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN progress jsonb NOT NULL DEFAULT '{}'; -- { <journey id>: { status, step, total, at } }
CREATE INDEX chat_sessions_agent_created ON chat_sessions (agent_id, created_at DESC);
