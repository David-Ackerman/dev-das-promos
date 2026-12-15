-- The photo the admin sent for a post (Telegram file_id), kept on its own: an AI
-- scene made from it replaces image_file_id, and "↩️ Minha foto" / the next 🖼️
-- need the original. Served at /img/<id>-admin.jpg. NULL = no photo from the admin.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS admin_file_id text;
