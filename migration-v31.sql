-- NEXKIT Pan 3.1. Execute ONLY after backing up an existing v3 database.
-- Existing resources, resource_links, resource_aliases, legacy_routes, events and events_v3 are retained.
ALTER TABLE resources ADD COLUMN created_at TEXT NOT NULL DEFAULT '2026-01-01 00:00:00';
ALTER TABLE resources ADD COLUMN deleted_at TEXT;
CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS alias_history (
  alias TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  retired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS resources_created_at ON resources(created_at DESC);
CREATE INDEX IF NOT EXISTS resource_links_active ON resource_links(resource_id, enabled);
CREATE INDEX IF NOT EXISTS events_v3_kind_time ON events_v3(kind, created);
CREATE INDEX IF NOT EXISTS events_v3_channel_time ON events_v3(channel, created);
CREATE INDEX IF NOT EXISTS events_old_kind_time ON events(kind, created);
INSERT OR IGNORE INTO site_settings(key,value) VALUES ('brand','NEXKIT Pan'), ('group_url',''),('group_text','加入群组立即获取资料'),('group_show','0'),('promo_url',''),('promo_text','新用户保存成功，立享 1TB 空间'),('promo_show','0');
