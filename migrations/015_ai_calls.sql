-- One row per AI call (a caption, a review…), to see which models are slow or busy (/stats).
-- `model` / `outcome` are the one that answered, or the last one tried; `attempts` has every
-- try behind it ([{model, ms, outcome}]), so a busy model shows up even when the next one saved the call.
CREATE TABLE IF NOT EXISTS ai_calls (
  id        bigserial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  task      text NOT NULL,
  model     text NOT NULL,
  ms        int NOT NULL,
  outcome   text NOT NULL,
  runtime   text NOT NULL,
  post_id   int REFERENCES posts(id),
  attempts  jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS ai_calls_at_idx ON ai_calls (at);
