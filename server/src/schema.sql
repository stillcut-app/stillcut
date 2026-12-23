PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA foreign_keys=ON;
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS owners (
 id TEXT PRIMARY KEY NOT NULL,
 created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY NOT NULL,
 id TEXT UNIQUE NOT NULL,
 owner TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
 device TEXT NOT NULL,
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner);
CREATE TABLE IF NOT EXISTS pairs (
 token TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL UNIQUE REFERENCES owners(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS items (
 id TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
 title TEXT NOT NULL, video INTEGER NOT NULL,
 width INTEGER NOT NULL, height INTEGER NOT NULL, duration REAL NOT NULL,
 bytes INTEGER NOT NULL, thumb INTEGER NOT NULL,
 created INTEGER NOT NULL, expires INTEGER, feedback INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS items_owner ON items(owner,created DESC);
CREATE INDEX IF NOT EXISTS items_expiry ON items(expires) WHERE expires IS NOT NULL;
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 kind TEXT NOT NULL, mime TEXT NOT NULL,
 bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, duration REAL NOT NULL,
 created INTEGER NOT NULL, updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
 doc TEXT NOT NULL DEFAULT '{}', thumb INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner,updated DESC);
CREATE TABLE IF NOT EXISTS object_uploads (
 id TEXT PRIMARY KEY NOT NULL,
 session TEXT NOT NULL, owner TEXT NOT NULL,
 bytes INTEGER NOT NULL, purpose TEXT NOT NULL, expires INTEGER NOT NULL,
 claimed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS bucket_files (
 key TEXT PRIMARY KEY NOT NULL,
 object_id TEXT NOT NULL,
 category TEXT NOT NULL,
 backend TEXT NOT NULL,
 remove_after INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS bucket_object ON bucket_files(category,object_id);
CREATE INDEX IF NOT EXISTS bucket_cleanup ON bucket_files(remove_after);
CREATE TRIGGER IF NOT EXISTS expire_upload_objects AFTER DELETE ON items
BEGIN
 UPDATE bucket_files SET remove_after=0 WHERE category='media' AND object_id=old.id;
END;
CREATE TRIGGER IF NOT EXISTS expire_project_objects AFTER DELETE ON projects
BEGIN
 UPDATE bucket_files SET remove_after=0 WHERE category='projects' AND object_id=old.id;
END;
CREATE TABLE IF NOT EXISTS api_keys (
 token TEXT PRIMARY KEY NOT NULL, id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
 label TEXT NOT NULL, scope TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, last_used INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS keys_owner ON api_keys(owner);
CREATE TABLE IF NOT EXISTS reports (
 id TEXT PRIMARY KEY NOT NULL,
 item TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL,
 email TEXT NOT NULL, created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS reports_age ON reports(created);
-- A viewer only receives the text that the owner explicitly published.
-- BLOB permits length(body) for quota checks without materializing the JSON.
CREATE TABLE IF NOT EXISTS guides (
 item TEXT PRIMARY KEY NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 revision TEXT NOT NULL, body BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
 id TEXT PRIMARY KEY NOT NULL,
 item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 author TEXT NOT NULL,
 message TEXT NOT NULL, stamp REAL, created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS comments_by_item ON comments(item,created);
CREATE TABLE IF NOT EXISTS reactions (
 item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 author TEXT NOT NULL, reaction TEXT NOT NULL,
 PRIMARY KEY(item,author)
) STRICT;
