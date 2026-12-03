-- =============================================================================
-- Rollback for 005_schema_slim — STRUCTURE ONLY (no data).
-- Recreate objects removed by 005. Data recovery requires the pg_dump taken
-- before applying 005; DROP TABLE cannot be undone by this script.
-- Remove the '005_schema_slim' row from schema_migrations after running this.
-- =============================================================================

CREATE TABLE IF NOT EXISTS otp_codes (
    id BIGSERIAL PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    code VARCHAR(32) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN DEFAULT FALSE,
    created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS media_migration_manifest (
    id VARCHAR(64) PRIMARY KEY,
    storage_key TEXT UNIQUE NOT NULL,
    local_path TEXT NOT NULL,
    file_size BIGINT NOT NULL,
    checksum_sha256 VARCHAR(64) NOT NULL,
    entity_table VARCHAR(64) NOT NULL,
    entity_id VARCHAR(64) NOT NULL,
    project_id VARCHAR(64),
    storage_provider VARCHAR(32) NOT NULL DEFAULT 'local',
    cloudinary_asset_id VARCHAR(128),
    cloudinary_public_id TEXT,
    secure_url TEXT,
    resource_type VARCHAR(32),
    format VARCHAR(32),
    bytes BIGINT,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    attempts INTEGER DEFAULT 0,
    last_error TEXT,
    migrated_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_media_migration_status ON media_migration_manifest(status);
CREATE INDEX IF NOT EXISTS idx_media_migration_entity ON media_migration_manifest(entity_table, entity_id);
CREATE INDEX IF NOT EXISTS idx_media_migration_project ON media_migration_manifest(project_id);

CREATE TABLE IF NOT EXISTS ocr_regions (
    id VARCHAR(64) PRIMARY KEY,
    project_id VARCHAR(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    start_sec DOUBLE PRECISION DEFAULT 0,
    end_sec DOUBLE PRECISION DEFAULT 0,
    x INTEGER DEFAULT 0,
    y INTEGER DEFAULT 0,
    width INTEGER DEFAULT 0,
    height INTEGER DEFAULT 0,
    ratio_x DOUBLE PRECISION DEFAULT 0,
    ratio_y DOUBLE PRECISION DEFAULT 0,
    ratio_w DOUBLE PRECISION DEFAULT 0,
    ratio_h DOUBLE PRECISION DEFAULT 0,
    mask_strength DOUBLE PRECISION DEFAULT 0.6,
    is_static BOOLEAN DEFAULT FALSE,
    text TEXT,
    confidence DOUBLE PRECISION,
    source VARCHAR(32) DEFAULT 'AUTO',
    type VARCHAR(32) DEFAULT 'blur',
    blur_radius DOUBLE PRECISION DEFAULT 8,
    opacity DOUBLE PRECISION DEFAULT 1,
    enabled BOOLEAN DEFAULT TRUE,
    status VARCHAR(32) DEFAULT 'DRAFT'
);
CREATE INDEX IF NOT EXISTS idx_ocr_regions_project ON ocr_regions(project_id, start_sec);

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS template_video_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS template_storage_provider VARCHAR(32) DEFAULT 'local',
    ADD COLUMN IF NOT EXISTS template_cloudinary_public_id TEXT,
    ADD COLUMN IF NOT EXISTS template_secure_url TEXT;

ALTER TABLE assets
    ADD COLUMN IF NOT EXISTS cloudinary_created_at TIMESTAMPTZ;

ALTER TABLE transcript_segments
    ADD COLUMN IF NOT EXISTS tts_duration_ms BIGINT;

ALTER TABLE provider_rate_limits
    ADD COLUMN IF NOT EXISTS tokens_per_minute INTEGER,
    ADD COLUMN IF NOT EXISTS updated_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE script_uploads
    ADD COLUMN IF NOT EXISTS storage_provider VARCHAR(32) DEFAULT 'local',
    ADD COLUMN IF NOT EXISTS cloudinary_asset_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT,
    ADD COLUMN IF NOT EXISTS secure_url TEXT,
    ADD COLUMN IF NOT EXISTS resource_type VARCHAR(32),
    ADD COLUMN IF NOT EXISTS format VARCHAR(32),
    ADD COLUMN IF NOT EXISTS bytes BIGINT;

ALTER TABLE scenes
    ADD COLUMN IF NOT EXISTS thumbnail_storage_provider VARCHAR(32) DEFAULT 'local',
    ADD COLUMN IF NOT EXISTS thumbnail_cloudinary_public_id TEXT,
    ADD COLUMN IF NOT EXISTS thumbnail_secure_url TEXT;

CREATE INDEX IF NOT EXISTS idx_cloudinary_assets_key ON cloudinary_assets(storage_key);
CREATE INDEX IF NOT EXISTS idx_sse_tickets_hash ON sse_tickets(ticket_hash);
