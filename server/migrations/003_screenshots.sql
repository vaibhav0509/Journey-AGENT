-- Masked screenshots of each step, taken on the passing replay that allowed the save (plan Phase 5 journey editor).
-- Keyed by what the step points at, so text-only edits keep them; replaced whenever the steps change.
CREATE TABLE journey_screenshots (
  agent_id   text NOT NULL,
  journey_id text NOT NULL,
  shots      jsonb NOT NULL, -- { <step key>: { image: <base64 jpeg>, box: {x, y, width, height} | null } }
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, journey_id),
  FOREIGN KEY (agent_id, journey_id) REFERENCES journeys (agent_id, journey_id) ON DELETE CASCADE
);
