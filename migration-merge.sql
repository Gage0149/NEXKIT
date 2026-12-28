-- NEXKIT merged edition: run ONCE on the existing NEXKIT-Pan D1 database
-- (which already has migration-v31.sql applied: site_settings, alias_history,
-- resources.created_at / deleted_at). Back up the database first.
-- This only ADDS columns/indexes; existing resources, short links, legacy
-- routes, settings and stats are untouched. Feishu data is not modified.
-- If a statement reports "duplicate column", that column already exists:
-- skip that one statement and continue with the rest. Do not re-run blindly.

ALTER TABLE resources ADD COLUMN code TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN feishu_record_id TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE resources ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN cover_file_token TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN cover_extra TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN publish_xhs TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN publish_xianyu TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN publish_twitter TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN link_status TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN synced_at TEXT;

-- One D1 row per Feishu record / resource code (empty values excluded so
-- pre-existing Pan-only resources with code='' never collide).
CREATE UNIQUE INDEX IF NOT EXISTS resources_code_unique
  ON resources(code) WHERE code <> '';
CREATE UNIQUE INDEX IF NOT EXISTS resources_feishu_record_unique
  ON resources(feishu_record_id) WHERE feishu_record_id <> '';
CREATE INDEX IF NOT EXISTS resources_synced_at ON resources(synced_at);
