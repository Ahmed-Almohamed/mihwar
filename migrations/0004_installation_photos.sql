CREATE TABLE IF NOT EXISTS installation_photos (
  attachment TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  content BLOB NOT NULL
);
