-- v2 迁移（历史文件，v3.1 升级不需要执行；保留是为了能从 v1 一步步升上来）。
CREATE TABLE IF NOT EXISTS aliases (
  alias TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  share_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS aliases_resource ON aliases(platform, share_id);
CREATE INDEX IF NOT EXISTS events_resource_kind ON events(platform, share_id, kind);
