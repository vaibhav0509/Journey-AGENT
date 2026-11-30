-- Agents and their published journeys, edited from the dashboard (plan Phase 5). Rows are validated again on load.
CREATE TABLE agents (
  id         text PRIMARY KEY,
  settings   jsonb NOT NULL, -- agent.json fields + system_md
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE journeys (
  agent_id   text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  journey_id text NOT NULL,
  body       jsonb NOT NULL, -- the step-format journey
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, journey_id)
);
