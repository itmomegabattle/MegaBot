ALTER TABLE legacy_snapshot_sources ADD COLUMN sealed boolean NOT NULL DEFAULT false;

CREATE FUNCTION preserve_legacy_snapshot_or_seal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NOT OLD.sealed AND NEW.sealed
           AND (NEW.migration_run_id, NEW.file_checksum, NEW.source_kind, NEW.original_bytes)
               IS NOT DISTINCT FROM
               (OLD.migration_run_id, OLD.file_checksum, OLD.source_kind, OLD.original_bytes) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'immutable_legacy_snapshot_source';
END;
$$;

DROP TRIGGER legacy_snapshot_sources_immutable ON legacy_snapshot_sources;
CREATE TRIGGER legacy_snapshot_sources_immutable BEFORE UPDATE OR DELETE ON legacy_snapshot_sources
    FOR EACH ROW EXECUTE FUNCTION preserve_legacy_snapshot_or_seal();

CREATE FUNCTION prevent_sealed_legacy_staging_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT sealed FROM legacy_snapshot_sources
        WHERE migration_run_id = NEW.migration_run_id FOR SHARE) THEN
        RAISE EXCEPTION 'legacy_archive_sealed';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER legacy_staging_records_sealed BEFORE INSERT ON legacy_staging_records
    FOR EACH ROW EXECUTE FUNCTION prevent_sealed_legacy_staging_insert();
