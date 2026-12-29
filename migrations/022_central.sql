-- What the admin changes on /admin (src/settings.ts), on top of the environment's settings,
-- and small state of the clocks (src/central.ts): one row per key.
CREATE TABLE IF NOT EXISTS settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Everything that goes to Instagram (src/instagram.ts).
-- kind:   story | feed | reel (one post) | carousel (the day's best deals)
-- status: queued -> running -> published | failed ; failed -> queued (the admin's retry)
-- files:  Telegram file_ids of the pictures, served at /ig/<id>-<n>.jpg for Instagram to fetch
CREATE TABLE IF NOT EXISTS instagram_posts (
  id            serial PRIMARY KEY,
  kind          text NOT NULL,
  post_id       integer REFERENCES posts(id),
  post_ids      integer[] NOT NULL,
  day           date NOT NULL DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date,
  status        text NOT NULL DEFAULT 'queued',
  files         jsonb NOT NULL DEFAULT '[]',
  media_id      text,
  permalink     text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
-- A deal goes out once per format, and there is one carousel a day, however many clocks tick.
CREATE UNIQUE INDEX IF NOT EXISTS instagram_posts_once_idx ON instagram_posts (kind, post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS instagram_posts_carousel_idx ON instagram_posts (day) WHERE kind = 'carousel';
CREATE INDEX IF NOT EXISTS instagram_posts_day_idx ON instagram_posts (day, kind);

-- A time the admin picked: the automatic queue spaces new posts from the others, not from this one.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS schedule_by_admin boolean NOT NULL DEFAULT false;
