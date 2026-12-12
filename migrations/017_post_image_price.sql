-- The branded picture shows the price. When the post's price changes afterwards,
-- /img/<id> serves the same picture without one (the Worker can't draw a new one).
ALTER TABLE posts ADD COLUMN IF NOT EXISTS image_price_cents integer;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS image_plain_file_id text;
