CREATE TABLE tenants (
  org_id TEXT PRIMARY KEY NOT NULL REFERENCES organization (id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  database_binding_name TEXT NOT NULL CHECK (length(trim(database_binding_name)) > 0),
  CHECK (
    (tier = 'shared' AND database_binding_name = 'HYPERDRIVE_SHARED') OR
    (tier = 'enterprise' AND database_binding_name = 'HYPERDRIVE_ENTERPRISE')
  )
);

-- Existing organizations use the shared database until explicitly provisioned otherwise.
INSERT OR IGNORE INTO tenants (org_id, tier, database_binding_name)
SELECT id, 'shared', 'HYPERDRIVE_SHARED' FROM organization
;
