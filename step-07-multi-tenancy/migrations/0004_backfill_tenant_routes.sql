-- Organizations created before the Step 07 tenant hook need their default route.
INSERT OR IGNORE INTO tenants (org_id, tier, database_binding_name)
SELECT id, 'shared', 'HYPERDRIVE_SHARED' FROM organization;
