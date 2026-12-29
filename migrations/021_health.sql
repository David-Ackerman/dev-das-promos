-- What the /admin health tab reads: until now both of these only went to the logs.
-- One row per search run. A run killed halfway keeps status 'running'.
-- status:  running -> ok | warnings | failed
-- sources: [{ "name": "Shopee", "found": 80, "ms": 41000, "error": "..." }]
-- skipped: { "blocked": 3, "fake": 5, "weak": 12, "photo": 1 }
-- steps:   { "housekeeping": 4000, "photos": 90000 } (ms)
CREATE TABLE IF NOT EXISTS collect_runs (
  id             serial PRIMARY KEY,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  status         text NOT NULL DEFAULT 'running',
  found          integer NOT NULL DEFAULT 0,
  previews       integer NOT NULL DEFAULT 0,
  auto_approved  integer NOT NULL DEFAULT 0,
  expired        integer NOT NULL DEFAULT 0,
  ended          integer NOT NULL DEFAULT 0,
  healed         integer NOT NULL DEFAULT 0,
  poll_winner    text,
  sources        jsonb NOT NULL DEFAULT '[]',
  skipped        jsonb NOT NULL DEFAULT '{}',
  steps          jsonb NOT NULL DEFAULT '{}',
  errors         jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS collect_runs_time_idx ON collect_runs (started_at);

-- One row per photo decision (src/images.ts), also for products that got no post.
-- outcome:  store (fine as it was) | ai | branded (fallback) | kept (a bad photo stayed) | skipped | error
-- problem:  white | text | forced
-- fallback: why there was no AI scene: failed | daily_limit | budget | no_model
-- attempts: [{ "model": "gemini:...", "outcome": "ok | error | rejected | budget", "ms": 9000, "error": "..." }]
CREATE TABLE IF NOT EXISTS image_runs (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  source       text NOT NULL,
  post_id      integer REFERENCES posts(id),
  title        text NOT NULL,
  outcome      text NOT NULL,
  problem      text,
  fallback     text,
  detail       text,
  check_error  text,
  attempts     jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS image_runs_at_idx ON image_runs (at);
