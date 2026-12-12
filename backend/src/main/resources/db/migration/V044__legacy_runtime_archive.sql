CREATE TABLE legacy_runtime_archives (
    migration_run_id text PRIMARY KEY REFERENCES legacy_snapshot_sources(migration_run_id),
    file_checksum text NOT NULL CHECK (file_checksum ~ '^[a-f0-9]{64}$'),
    original_bytes bytea NOT NULL CHECK (octet_length(original_bytes) BETWEEN 2 AND 67108864),
    pending_sheet_exports integer NOT NULL CHECK (pending_sheet_exports >= 0),
    CHECK (encode(sha256(original_bytes), 'hex') = file_checksum)
);

CREATE TRIGGER legacy_runtime_archives_immutable BEFORE UPDATE OR DELETE ON legacy_runtime_archives
    FOR EACH ROW EXECUTE FUNCTION preserve_legacy_snapshot_source();
