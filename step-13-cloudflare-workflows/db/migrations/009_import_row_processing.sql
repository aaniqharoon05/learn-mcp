-- The consumer claims a row with status 'processing' inside its transaction so
-- a redelivered message sees the row and skips it instead of inserting a second order.
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_status_check;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_status_check
  CHECK (status IN ('processing', 'succeeded', 'failed'));
