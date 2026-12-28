-- NEXKIT merged edition: FRESH-install schema for an empty D1 database.
-- Existing NEXKIT-Pan databases must NOT run this; run migration-merge.sql
-- instead (see README). Includes the legacy v2 tables so old short links
-- and old stats keep resolving exactly as before.

CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, platform TEXT NOT NULL, share_id TEXT NOT NULL, kind TEXT NOT NULL, visitor TEXT, source TEXT, device TEXT, country TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS events_date ON events(created,platform,share_id);
CREATE TABLE IF NOT EXISTS links (platform TEXT, share_id TEXT, title TEXT, pwd TEXT, enabled INTEGER DEFAULT 1, PRIMARY KEY(platform,share_id));
CREATE TABLE IF NOT EXISTS aliases (alias TEXT PRIMARY KEY, platform TEXT NOT NULL, share_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS aliases_resource ON aliases(platform,share_id);
CREATE INDEX IF NOT EXISTS events_resource_kind ON events(platform,share_id,kind);

CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  cover TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT '2026-01-01 00:00:00',
  deleted_at TEXT,
  -- merged-edition sync cache (Feishu is master; see migration-merge.sql)
  code TEXT NOT NULL DEFAULT '',
  feishu_record_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  cover_file_token TEXT NOT NULL DEFAULT '',
  cover_extra TEXT NOT NULL DEFAULT '',
  publish_xhs TEXT NOT NULL DEFAULT '',
  publish_xianyu TEXT NOT NULL DEFAULT '',
  publish_twitter TEXT NOT NULL DEFAULT '',
  link_status TEXT NOT NULL DEFAULT '',
  synced_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS resources_code_unique
  ON resources(code) WHERE code <> '';
CREATE UNIQUE INDEX IF NOT EXISTS resources_feishu_record_unique
  ON resources(feishu_record_id) WHERE feishu_record_id <> '';
CREATE INDEX IF NOT EXISTS resources_created_at ON resources(created_at DESC);
CREATE INDEX IF NOT EXISTS resources_synced_at ON resources(synced_at);

CREATE TABLE IF NOT EXISTS resource_links (resource_id TEXT NOT NULL,platform TEXT NOT NULL,share_id TEXT NOT NULL,pwd TEXT DEFAULT '',enabled INTEGER DEFAULT 1,PRIMARY KEY(resource_id,platform),UNIQUE(platform,share_id));
CREATE INDEX IF NOT EXISTS resource_links_active ON resource_links(resource_id,enabled);
CREATE TABLE IF NOT EXISTS resource_aliases (alias TEXT PRIMARY KEY,resource_id TEXT NOT NULL,channel TEXT NOT NULL DEFAULT '',UNIQUE(resource_id,channel));
CREATE TABLE IF NOT EXISTS legacy_routes (platform TEXT,share_id TEXT,resource_id TEXT NOT NULL,PRIMARY KEY(platform,share_id));
CREATE TABLE IF NOT EXISTS events_v3 (id INTEGER PRIMARY KEY,resource_id TEXT NOT NULL,platform TEXT,kind TEXT NOT NULL,channel TEXT,visitor TEXT,source TEXT,device TEXT,country TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS ev3_date ON events_v3(created,resource_id,kind);
CREATE INDEX IF NOT EXISTS ev3_resource ON events_v3(resource_id,kind);
CREATE INDEX IF NOT EXISTS events_v3_kind_time ON events_v3(kind,created);
CREATE INDEX IF NOT EXISTS events_v3_channel_time ON events_v3(channel,created);
CREATE INDEX IF NOT EXISTS events_old_kind_time ON events(kind,created);

CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS alias_history (alias TEXT PRIMARY KEY,resource_id TEXT NOT NULL,channel TEXT NOT NULL DEFAULT '',retired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT OR IGNORE INTO site_settings(key,value) VALUES ('brand','NEXKIT'),('group_url',''),('group_text','加入群组立即获取资料'),('group_show','0'),('promo_url',''),('promo_text','新用户保存成功，立享 1TB 空间'),('promo_show','0');
