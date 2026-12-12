-- Which version of the prompt wrote the post's caption ("caption@2026-12-12"); null for
-- template and typed lines. /stats compares clicks per version.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS prompt_version text;
