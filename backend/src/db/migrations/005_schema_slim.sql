-- =============================================================================
-- Migration: 005_schema_slim
-- Purpose: Remove tables/columns/indexes with no live runtime consumer.
--          Complements the slimmed postgresSchema.sql for existing databases.
-- Target: PostgreSQL 16+
-- Safe for repeated/idempotent execution. No BEGIN/COMMIT here: schema.js
-- wraps this file in a single transaction.
-- =============================================================================

-- 1. Dead tables (legacy OTP + one-off Cloudinary migration tooling + retired mask feature)
DROP TABLE IF EXISTS otp_codes;
DROP TABLE IF EXISTS media_migration_manifest;
DROP TABLE IF EXISTS ocr_regions;

-- 2. Dead columns on live tables
ALTER TABLE projects
    DROP COLUMN IF EXISTS template_video_id,
    DROP COLUMN IF EXISTS template_storage_provider,
    DROP COLUMN IF EXISTS template_cloudinary_public_id,
    DROP COLUMN IF EXISTS template_secure_url;

ALTER TABLE assets
    DROP COLUMN IF EXISTS cloudinary_created_at;

ALTER TABLE transcript_segments
    DROP COLUMN IF EXISTS tts_duration_ms;

ALTER TABLE provider_rate_limits
    DROP COLUMN IF EXISTS tokens_per_minute,
    DROP COLUMN IF EXISTS updated_date;

ALTER TABLE script_uploads
    DROP COLUMN IF EXISTS storage_provider,
    DROP COLUMN IF EXISTS cloudinary_asset_id,
    DROP COLUMN IF EXISTS cloudinary_public_id,
    DROP COLUMN IF EXISTS secure_url,
    DROP COLUMN IF EXISTS resource_type,
    DROP COLUMN IF EXISTS format,
    DROP COLUMN IF EXISTS bytes;

ALTER TABLE scenes
    DROP COLUMN IF EXISTS thumbnail_storage_provider,
    DROP COLUMN IF EXISTS thumbnail_cloudinary_public_id,
    DROP COLUMN IF EXISTS thumbnail_secure_url;

-- 3. Indexes that duplicate an existing UNIQUE constraint
DROP INDEX IF EXISTS idx_cloudinary_assets_key;
DROP INDEX IF EXISTS idx_sse_tickets_hash;
