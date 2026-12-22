-- Slows down password guessing on /admin: one row per address (a salted hash of
-- the IPv4, or of the IPv6 /64), reused when its 15-minute window ends.
CREATE TABLE IF NOT EXISTS admin_login_attempts (
  address_hash  text PRIMARY KEY,
  attempts      integer NOT NULL,
  window_start  timestamptz NOT NULL DEFAULT now()
);
