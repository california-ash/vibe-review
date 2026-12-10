-- Project collaborators. The project's creator is its owner; members are people the owner
-- (or another member) invited. Owners, members and admins can upload versions and change the project.
-- An invite for someone who hasn't signed in yet is kept by email and claimed at their first sign-in.
CREATE TABLE project_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  email text CHECK (email = lower(email)),
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) <> (email IS NULL))
);
CREATE UNIQUE INDEX project_members_user ON project_members(project_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX project_members_email ON project_members(project_id, email) WHERE email IS NOT NULL;
CREATE INDEX project_members_by_user ON project_members(user_id);
CREATE INDEX project_members_pending ON project_members(email) WHERE email IS NOT NULL;
