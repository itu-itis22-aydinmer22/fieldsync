CREATE TABLE IF NOT EXISTS sites (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  -- Change counter. Updating this row locks it until commit, so sequence
  -- numbers become visible in order. A plain SEQUENCE would not guarantee that,
  -- and a client could move its cursor past a change that commits late.
  seq bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES sites,
  username text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES sites,
  title text NOT NULL,
  location text NOT NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
  assignee_id uuid REFERENCES users,
  note text NOT NULL DEFAULT '',
  note_version integer NOT NULL DEFAULT 0,
  seq bigint NOT NULL,
  UNIQUE (site_id, seq)
);
-- One row per client operation: the idempotency record.
CREATE TABLE IF NOT EXISTS applied_ops (
  op_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  task_id uuid NOT NULL,
  body jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('applied', 'conflict', 'rejected')),
  reason text,
  applied_at timestamptz NOT NULL DEFAULT now()
);
-- Every note anyone wrote, including the ones that lost a conflict.
CREATE TABLE IF NOT EXISTS note_revisions (
  id bigserial PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks,
  op_id uuid NOT NULL,
  author_id uuid NOT NULL REFERENCES users,
  text text NOT NULL,
  won boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS photo_blobs (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users,
  sha256 text NOT NULL,
  bytes bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS task_photos (
  id bigserial PRIMARY KEY,
  photo_id uuid NOT NULL REFERENCES photo_blobs,
  task_id uuid NOT NULL REFERENCES tasks
);
CREATE INDEX IF NOT EXISTS task_photos_task ON task_photos (task_id);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  family uuid NOT NULL,
  parent_hash text,
  used_at timestamptz,
  revoked boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS refresh_tokens_family ON refresh_tokens (family);
