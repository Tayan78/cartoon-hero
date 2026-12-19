-- Rollback för 0023 (körs bara för hand). SQLite 3.35+ / D1 stöder DROP COLUMN.
ALTER TABLE inv_tasks DROP COLUMN note;
