ALTER TABLE tasks ADD COLUMN legacy_faculty_workflow jsonb;
ALTER TABLE tasks ADD CONSTRAINT tasks_legacy_faculty_workflow_check CHECK (
    legacy_faculty_workflow IS NULL OR (faculty_id IS NOT NULL
        AND jsonb_typeof(legacy_faculty_workflow) = 'object'
        AND legacy_faculty_workflow @> '{"schema":1}'::jsonb
        AND NOT jsonb_exists(legacy_faculty_workflow, 'drafts'))
);
