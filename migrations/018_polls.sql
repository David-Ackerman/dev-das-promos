-- Weekly polls (src/polls.ts): one for the groups (Telegram + WhatsApp), one for X.
-- status: pending -> sending -> open -> closing -> closed -> applied | ignored
--         pending -> declined | expired;  sending -> failed (nothing went out)
--         closing -> open again when a count failed (close_attempts, at most 3 tries)
-- status_at: when it got its status; a poll stuck in sending/closing (the Worker
--         stopped halfway) is picked up again by the hourly tick.
-- options: [{ "slug": "ssd", "label": "💾 SSD e armazenamento" }], in the order shown.
-- votes:   totals per option (same order), from the places that can count them.
-- winner:  the winning category's slug; it steers searches (groups) or X's slots (x)
--          from the admin's ✅ until applied_until.
CREATE TABLE IF NOT EXISTS polls (
  id                  serial PRIMARY KEY,
  audience            text NOT NULL,
  question            text NOT NULL,
  options             jsonb NOT NULL,
  hours               integer NOT NULL,
  status              text NOT NULL DEFAULT 'pending',
  status_at           timestamptz NOT NULL DEFAULT now(),
  close_attempts      integer NOT NULL DEFAULT 0,
  preview_chat_id     text,
  preview_message_id  bigint,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  closes_at           timestamptz,
  closed_at           timestamptz,
  votes               jsonb,
  winner              text,
  applied_until       timestamptz
);
CREATE INDEX IF NOT EXISTS polls_audience_idx ON polls (audience, created_at);

-- Where each poll went: one row per channel + target, so a retry never sends twice.
-- external_id: Telegram message id / WhatsApp message id / tweet id. votes: that place's count, when it has one.
CREATE TABLE IF NOT EXISTS poll_messages (
  poll_id      integer NOT NULL REFERENCES polls(id),
  channel      text NOT NULL,
  target       text NOT NULL,
  external_id  text,
  votes        jsonb,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, channel, target)
);
