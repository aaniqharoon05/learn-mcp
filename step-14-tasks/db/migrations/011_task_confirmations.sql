-- Step 14: store the size of a >12-month report while its task waits in
-- input_required. The workflow and tasks/get both read this tenant-scoped row;
-- no task state lives in Worker memory.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS confirmation_meta jsonb;
