-- Client spaces (freelancer mode). People invited to a space can see every project in it and leave
-- feedback. In freelancer mode, reviewers only see spaces they belong to; in company mode this table
-- is unused for visibility (everyone in the company sees everything).
-- Like project_members, an invite for someone who hasn't signed in yet is kept by email.
CREATE TABLE space_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  email text CHECK (email = lower(email)),
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) <> (email IS NULL))
);
CREATE UNIQUE INDEX space_members_user ON space_members(space_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX space_members_email ON space_members(space_id, email) WHERE email IS NOT NULL;
CREATE INDEX space_members_by_user ON space_members(user_id);
CREATE INDEX space_members_pending ON space_members(email) WHERE email IS NOT NULL;

-- One-time email sign-in links. Only a hash of the token is stored.
CREATE TABLE login_links (
  token_hash text PRIMARY KEY,
  email text NOT NULL CHECK (email = lower(email)),
  next text NOT NULL DEFAULT '/',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_links_recent ON login_links(email, created_at);
