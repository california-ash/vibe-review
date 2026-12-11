-- Prototype files kept in the database (STORAGE_DRIVER=postgres), for hosts without shared disk.
CREATE TABLE IF NOT EXISTS stored_files (
  key text PRIMARY KEY,
  content_type text NOT NULL,
  body bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
