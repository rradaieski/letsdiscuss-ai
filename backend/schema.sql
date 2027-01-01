-- Banco D1 da ferramenta de discussão do letsdiscuss.ai
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  linkedin_sub TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  picture TEXT,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- status: approved | pending | rejected
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  ai_tone TEXT,
  ai_relevance TEXT,
  ai_decision TEXT,
  ai_reason TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_thread ON comments(thread, status, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id, created_at);

-- Síntese do debate, uma por artigo
CREATE TABLE IF NOT EXISTS summaries (
  thread TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  comment_count INTEGER NOT NULL,
  last_comment_id INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Estado do login OAuth (proteção CSRF), apagado após uso
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Newsletter. status: pending (falta confirmar) | confirmed. Quem cancela é apagado.
CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  consent_at TEXT NOT NULL DEFAULT (datetime('now')),
  confirm_sent_at TEXT,
  confirmed_at TEXT
);

-- Um envio por artigo; deliveries registra quem já recebeu (evita e-mail repetido).
CREATE TABLE IF NOT EXISTS newsletter_issues (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS newsletter_deliveries (
  slug TEXT NOT NULL REFERENCES newsletter_issues(slug) ON DELETE CASCADE,
  subscriber_id INTEGER NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (slug, subscriber_id)
);
CREATE INDEX IF NOT EXISTS idx_deliveries_sent ON newsletter_deliveries(sent_at);
