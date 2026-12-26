-- Archiving hides a project or a space (with everything in it) without losing anything.
-- A project counts as archived when it is archived itself or when its space is.
ALTER TABLE projects ADD COLUMN archived_at timestamptz;
ALTER TABLE projects ADD COLUMN archived_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE spaces ADD COLUMN archived_at timestamptz;
ALTER TABLE spaces ADD COLUMN archived_by uuid REFERENCES users(id) ON DELETE SET NULL;
