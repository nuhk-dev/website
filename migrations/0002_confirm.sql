-- Confirmation flow: the table is empty, so replace it rather than alter it.
DROP TABLE IF EXISTS subscribers;
CREATE TABLE subscribers (
  email        TEXT PRIMARY KEY NOT NULL COLLATE NOCASE CHECK (length(email) BETWEEN 3 AND 254),
  added_at     TEXT NOT NULL,          -- YYYY-MM-DD, UTC
  confirmed_at TEXT,                   -- YYYY-MM-DD, UTC; NULL until confirmed
  token        TEXT NOT NULL UNIQUE,   -- 43-char base64url of 32 random bytes; the capability in every link
  last_sent_at TEXT NOT NULL           -- ISO 8601 UTC time the last confirmation email was sent
) WITHOUT ROWID;
