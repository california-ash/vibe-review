CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text UNIQUE NOT NULL,           -- Entra object id (oid), or dev:<name>
  email text,
  name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'reviewer' CHECK (role IN ('reviewer','designer','admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  linear_team_id text,
  monday_board_id text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number int NOT NULL,
  what text NOT NULL,
  why text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('draft','review','changes','approved')),
  source text NOT NULL DEFAULT 'Other',
  figma_url text,
  ticket_url text,
  entry text NOT NULL,
  screens text[] NOT NULL DEFAULT '{}',
  total_bytes bigint NOT NULL DEFAULT 0,
  author uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number)
);

CREATE TABLE IF NOT EXISTS version_files (
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path text NOT NULL,
  size bigint NOT NULL,
  content_type text NOT NULL,
  PRIMARY KEY (version_id, path)
);

CREATE TABLE IF NOT EXISTS steering_files (
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path text NOT NULL,
  content text NOT NULL,
  PRIMARY KEY (version_id, path)
);

CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES comments(id) ON DELETE CASCADE,
  author uuid REFERENCES users(id),
  kind text NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','changes','approve')),
  body text NOT NULL DEFAULT '',
  screen text,
  x real CHECK (x IS NULL OR (x >= 0 AND x <= 100)),
  y real CHECK (y IS NULL OR y >= 0),
  pin_number int,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  external_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_version_idx ON comments(version_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id),
  action text NOT NULL,
  target text,
  at timestamptz NOT NULL DEFAULT now()
);
