-- Bulk order import tracking. One row per import, and one row per CSV data row.
-- (org_id, import_id, row_number) is the idempotency key the queue consumer uses
-- so a redelivered message never inserts the same order twice.
CREATE TABLE IF NOT EXISTS imports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id uuid NOT NULL,
  started_by_user_id text NOT NULL CHECK (length(trim(started_by_user_id)) > 0),
  status text NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'refused', 'failed')),
  total_rows integer NOT NULL CHECK (total_rows >= 0),
  succeeded_rows integer NOT NULL DEFAULT 0 CHECK (succeeded_rows >= 0),
  failed_rows integer NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS import_rows (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  reason text,
  order_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON imports;
CREATE POLICY tenant_isolation ON imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
DROP POLICY IF EXISTS tenant_isolation ON import_rows;
CREATE POLICY tenant_isolation ON import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE imports, import_rows TO stockroom_connector;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE imports, import_rows FROM stockroom_connector;
