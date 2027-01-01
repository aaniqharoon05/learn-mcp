-- One durable sales report run per (org_id, report_id). The Workflow writes its
-- progress and final summary here; RLS keeps each company's reports to itself.
CREATE TABLE IF NOT EXISTS reports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  report_id uuid NOT NULL,
  started_by_user_id text NOT NULL CHECK (length(trim(started_by_user_id)) > 0),
  approved_by_user_id text,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'published', 'expired', 'refused', 'failed')),
  current_step text NOT NULL,
  summary jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON reports;
CREATE POLICY tenant_isolation ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE reports TO stockroom_connector;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE reports FROM stockroom_connector;
