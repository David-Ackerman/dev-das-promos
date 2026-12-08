-- AI images made (free or paid), for IMAGE_DAILY_LIMIT and IMAGE_PAID_MONTHLY_USD.
CREATE TABLE IF NOT EXISTS image_usage (
  id          serial PRIMARY KEY,
  model       text NOT NULL,
  cost_usd    numeric NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS image_usage_time_idx ON image_usage (created_at);

-- Mercado Livre products sent to the admin to make affiliate links: one batch a day, no repeats.
CREATE TABLE IF NOT EXISTS ml_suggestions (
  external_id  text NOT NULL,
  day          date NOT NULL,
  title        text NOT NULL,
  PRIMARY KEY (external_id, day)
);
