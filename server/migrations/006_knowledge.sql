-- Knowledge base (plan 5.6): each agent's sources, split into chunks with an embedding and a full-text index for hybrid search.
CREATE EXTENSION IF NOT EXISTS vector; -- pgvector, built into Neon

CREATE TABLE knowledge_sources (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id   text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  title      text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('text', 'file', 'url')),
  url        text,
  chars      integer NOT NULL,
  model      text NOT NULL, -- the embedding model; search only compares vectors from the same model
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_sources_agent ON knowledge_sources (agent_id, created_at DESC);

-- shortcut: the vector column has no fixed size, so there is no ANN index and search scans one agent's chunks
-- (capped at 2,000 per agent in server.ts); add an HNSW index on a fixed-size column if agents need much more.
CREATE TABLE knowledge_chunks (
  id        bigserial PRIMARY KEY,
  source_id uuid NOT NULL REFERENCES knowledge_sources (id) ON DELETE CASCADE,
  agent_id  text NOT NULL,
  text      text NOT NULL,
  embedding vector NOT NULL,
  tsv       tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED
);
CREATE INDEX knowledge_chunks_agent ON knowledge_chunks (agent_id);
CREATE INDEX knowledge_chunks_tsv ON knowledge_chunks USING gin (tsv);
