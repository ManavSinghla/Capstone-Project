-- Non-destructive, idempotent migration for Detectability, Local Calibration,
-- Negative Evidence Verification, Measurement Uncertainty, Evidence Fusion,
-- Adaptive Capture Optimization, and Research Benchmarking Extensions.
-- Also reconciles schema drift tables (package_surfaces, declaration_observations,
-- cross_panel_conflicts, capture_guidance_events) missing from 20261104000000_init.

-- =============================================================================
--  Guarded Enum Creations
-- =============================================================================

DO $$ BEGIN
    CREATE TYPE "SessionLifecycleStatus" AS ENUM (
        'INSPECTION_IN_PROGRESS',
        'ADDITIONAL_CAPTURE_REQUIRED',
        'EVIDENCE_SUFFICIENT',
        'MANUAL_REVIEW_REQUIRED',
        'INSPECTION_COMPLETED'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "NegativeEvidenceState" AS ENUM (
        'PRESENT_VERIFIED',
        'PRESENT_UNCERTAIN',
        'CONFLICTING_EVIDENCE',
        'UNREADABLE',
        'NOT_CAPTURED',
        'MISSING_CONFIRMED',
        'NOT_APPLICABLE'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "DetectabilityBucket" AS ENUM (
        'GREEN',
        'YELLOW',
        'RED',
        'GREY'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "CalibrationMethod" AS ENUM (
        'ARUCO_MARKER',
        'PLANAR_HOMOGRAPHY',
        'CYLINDRICAL_RECTIFICATION',
        'PACKAGE_CONTOUR',
        'UNCALIBRATED'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "DatasetScope" AS ENUM (
        'SYNTHETIC',
        'SIMULATED',
        'REAL_WORLD'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- =============================================================================
--  Additive Extensions to Existing Tables
-- =============================================================================

ALTER TABLE "inspections"
    ADD COLUMN IF NOT EXISTS "owner_id" TEXT,
    ADD COLUMN IF NOT EXISTS "session_status" "SessionLifecycleStatus" NOT NULL DEFAULT 'INSPECTION_IN_PROGRESS',
    ADD COLUMN IF NOT EXISTS "capture_budget" INTEGER NOT NULL DEFAULT 6,
    ADD COLUMN IF NOT EXISTS "captures_used" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "termination_reason" TEXT,
    ADD COLUMN IF NOT EXISTS "pipeline_step" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "calibration_summary" JSONB,
    ADD COLUMN IF NOT EXISTS "detectability_summary" JSONB,
    ADD COLUMN IF NOT EXISTS "evidence_summary" JSONB,
    ADD COLUMN IF NOT EXISTS "prominence_summary" JSONB;

CREATE INDEX IF NOT EXISTS "inspections_owner_id_idx" ON "inspections"("owner_id");

ALTER TABLE "uploaded_images"
    ALTER COLUMN "image_width_px" DROP NOT NULL,
    ALTER COLUMN "image_height_px" DROP NOT NULL;

ALTER TABLE "uploaded_images"
    ADD COLUMN IF NOT EXISTS "perceptual_hash" TEXT,
    ADD COLUMN IF NOT EXISTS "glare_percentage" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "shadow_percentage" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "local_contrast_mean" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "rectification_applied" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "view_order" INTEGER NOT NULL DEFAULT 0;

-- =============================================================================
--  Idempotent Creation of Schema-Drift Tables (if omitted in init migration)
-- =============================================================================

CREATE TABLE IF NOT EXISTS "package_surfaces" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "uploaded_image_id" TEXT,
    "panel_type" "PanelType" NOT NULL DEFAULT 'PDP',
    "relation_to_primary" TEXT NOT NULL DEFAULT 'PRIMARY_ANCHOR',
    "coverage_weight" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reg_confidence" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "curvature_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "is_curved_surface" BOOLEAN NOT NULL DEFAULT false,
    "perspective_skew_deg" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "surface_summary" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_surfaces_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "declaration_observations" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "package_surface_id" TEXT,
    "uploaded_image_id" TEXT,
    "surface_region_id" TEXT,
    "correlation_group_id" TEXT,
    "panel_type" "PanelType" NOT NULL DEFAULT 'PDP',
    "field_type" TEXT NOT NULL,
    "raw_text" TEXT NOT NULL,
    "normalized_value" TEXT,
    "ocr_confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "view_reg_confidence" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "weighted_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "normalized_surface_bbox" JSONB,
    "raw_bbox_px" JSONB,
    "rectified_bbox_px" JSONB,
    "local_quality_score" DOUBLE PRECISION,
    "calibration_reliability" DOUBLE PRECISION,
    "measured_height_px" DOUBLE PRECISION,
    "measured_height_mm" DOUBLE PRECISION,
    "height_uncertainty_mm" DOUBLE PRECISION,
    "extraction_source" TEXT,
    "ml_confidence" DOUBLE PRECISION,
    "processing_history" JSONB,
    "is_selected_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "declaration_observations_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "declaration_observations"
    ADD COLUMN IF NOT EXISTS "uploaded_image_id" TEXT,
    ADD COLUMN IF NOT EXISTS "surface_region_id" TEXT,
    ADD COLUMN IF NOT EXISTS "correlation_group_id" TEXT,
    ADD COLUMN IF NOT EXISTS "raw_bbox_px" JSONB,
    ADD COLUMN IF NOT EXISTS "rectified_bbox_px" JSONB,
    ADD COLUMN IF NOT EXISTS "local_quality_score" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "calibration_reliability" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "measured_height_px" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "measured_height_mm" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "height_uncertainty_mm" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "extraction_source" TEXT,
    ADD COLUMN IF NOT EXISTS "ml_confidence" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "processing_history" JSONB;

CREATE INDEX IF NOT EXISTS "declaration_observations_inspection_id_field_type_idx"
    ON "declaration_observations"("inspection_id", "field_type");

CREATE TABLE IF NOT EXISTS "cross_panel_conflicts" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "field_type" TEXT NOT NULL,
    "rule_code" TEXT,
    "distinct_values" JSONB NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'HIGH',
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolution_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cross_panel_conflicts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "capture_guidance_events" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "recommended_panel" "PanelType",
    "priority_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reason" TEXT NOT NULL,
    "satisfied" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capture_guidance_events_pkey" PRIMARY KEY ("id")
);

-- =============================================================================
--  New Research Extension Tables
-- =============================================================================

CREATE TABLE IF NOT EXISTS "surface_regions" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "package_surface_id" TEXT,
    "uploaded_image_id" TEXT,
    "panel_type" "PanelType" NOT NULL DEFAULT 'PDP',
    "region_row" INTEGER NOT NULL,
    "region_col" INTEGER NOT NULL,
    "u_min" DOUBLE PRECISION NOT NULL,
    "v_min" DOUBLE PRECISION NOT NULL,
    "u_max" DOUBLE PRECISION NOT NULL,
    "v_max" DOUBLE PRECISION NOT NULL,
    "coverage_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sharpness_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "glare_ratio" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "shadow_ratio" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "contrast_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "curvature_penalty" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "perspective_angle_deg" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "effective_px_per_mm" DOUBLE PRECISION,
    "is_rectified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surface_regions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "surface_regions_inspection_id_panel_type_idx"
    ON "surface_regions"("inspection_id", "panel_type");

CREATE TABLE IF NOT EXISTS "image_registration_transforms" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "source_image_id" TEXT NOT NULL,
    "target_image_id" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "homography_matrix" JSONB,
    "orb_good_matches" INTEGER NOT NULL DEFAULT 0,
    "ransac_inliers" INTEGER NOT NULL DEFAULT 0,
    "text_jaccard" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "phash_distance" INTEGER,
    "overlap_ratio" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "viewpoint_similarity" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "correlation_group_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "image_registration_transforms_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "image_registration_transforms_inspection_id_idx"
    ON "image_registration_transforms"("inspection_id");

CREATE TABLE IF NOT EXISTS "local_calibration_records" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "uploaded_image_id" TEXT NOT NULL,
    "panel_type" "PanelType" NOT NULL DEFAULT 'PDP',
    "method" "CalibrationMethod" NOT NULL DEFAULT 'UNCALIBRATED',
    "is_calibrated" BOOLEAN NOT NULL DEFAULT false,
    "is_valid" BOOLEAN NOT NULL DEFAULT false,
    "homography_matrix" JSONB,
    "cylindrical_params" JSONB,
    "global_px_per_mm" DOUBLE PRECISION,
    "local_px_per_mm_grid" JSONB,
    "distortion_residual_px" DOUBLE PRECISION,
    "aruco_marker_ids" JSONB,
    "reference_bbox_px" JSONB,
    "uncertainty_std_ratio" DOUBLE PRECISION,
    "fallback_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "local_calibration_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "local_calibration_records_inspection_id_idx"
    ON "local_calibration_records"("inspection_id");

CREATE TABLE IF NOT EXISTS "detectability_maps" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "field_type" TEXT NOT NULL,
    "rule_code" TEXT,
    "panel_type" "PanelType",
    "grid_rows" INTEGER NOT NULL DEFAULT 4,
    "grid_cols" INTEGER NOT NULL DEFAULT 4,
    "region_cells" JSONB NOT NULL,
    "overall_detectability" DOUBLE PRECISION NOT NULL,
    "coverage_score" DOUBLE PRECISION NOT NULL,
    "expected_min_char_mm" DOUBLE PRECISION,
    "status_bucket" "DetectabilityBucket" NOT NULL,
    "uncaptured_fraction" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "low_detectability_reasons" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "detectability_maps_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "detectability_maps_inspection_id_field_type_idx"
    ON "detectability_maps"("inspection_id", "field_type");

CREATE TABLE IF NOT EXISTS "measurement_intervals" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "rule_code" TEXT NOT NULL,
    "field_type" TEXT NOT NULL,
    "estimated_mm" DOUBLE PRECISION,
    "lower_bound_mm" DOUBLE PRECISION,
    "upper_bound_mm" DOUBLE PRECISION,
    "uncertainty_mm" DOUBLE PRECISION,
    "required_min_mm" DOUBLE PRECISION,
    "confidence_level" DOUBLE PRECISION NOT NULL DEFAULT 0.95,
    "estimation_method" TEXT NOT NULL,
    "calibration_method" TEXT NOT NULL,
    "evidence_sources" JSONB NOT NULL,
    "is_valid" BOOLEAN NOT NULL DEFAULT false,
    "inter_view_consistency_score" DOUBLE PRECISION,
    "consistency_flag" TEXT,
    "verdict" "RuleStatus" NOT NULL DEFAULT 'NEEDS_REVIEW',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "measurement_intervals_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "measurement_intervals_inspection_id_rule_code_idx"
    ON "measurement_intervals"("inspection_id", "rule_code");

CREATE TABLE IF NOT EXISTS "evidence_correlation_groups" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "field_type" TEXT NOT NULL,
    "normalized_signature" TEXT NOT NULL,
    "member_observation_ids" JSONB NOT NULL,
    "member_image_ids" JSONB NOT NULL,
    "effective_independent_count" DOUBLE PRECISION NOT NULL,
    "duplicate_count" INTEGER NOT NULL DEFAULT 0,
    "fused_confidence" DOUBLE PRECISION NOT NULL,
    "has_value_conflict" BOOLEAN NOT NULL DEFAULT false,
    "conflict_values" JSONB,
    "provenance_summary" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_correlation_groups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "evidence_correlation_groups_inspection_id_field_type_idx"
    ON "evidence_correlation_groups"("inspection_id", "field_type");

CREATE TABLE IF NOT EXISTS "capture_recommendations" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "step_index" INTEGER NOT NULL DEFAULT 0,
    "action_type" TEXT NOT NULL,
    "target_panel" "PanelType",
    "target_region" JSONB,
    "target_fields" JSONB NOT NULL,
    "expected_detectability_gain" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "uncertainty_reduction" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "decision_error_reduction" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "novelty_independence" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "capture_effort" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "utility_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "geometry_guidance_type" TEXT NOT NULL DEFAULT 'QUALITATIVE',
    "guidance_text" TEXT NOT NULL,
    "numerical_pose_hint" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capture_recommendations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "capture_recommendations_inspection_id_step_index_idx"
    ON "capture_recommendations"("inspection_id", "step_index");

CREATE TABLE IF NOT EXISTS "compliance_decision_evidence" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "rule_code" TEXT NOT NULL,
    "field_type" TEXT,
    "negative_evidence_state" "NegativeEvidenceState" NOT NULL,
    "rule_status" "RuleStatus" NOT NULL,
    "coverage_completeness" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "validated_detectability" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "expected_min_char_mm" DOUBLE PRECISION,
    "below_threshold_risk" BOOLEAN NOT NULL DEFAULT false,
    "correlation_group_id" TEXT,
    "measurement_interval_id" TEXT,
    "decision_explanation" TEXT NOT NULL,
    "requires_manual_review" BOOLEAN NOT NULL DEFAULT false,
    "provenance_chain" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_decision_evidence_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "compliance_decision_evidence_inspection_id_rule_code_idx"
    ON "compliance_decision_evidence"("inspection_id", "rule_code");

CREATE TABLE IF NOT EXISTS "benchmark_experiments" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT,
    "experiment_name" TEXT NOT NULL,
    "dataset_scope" "DatasetScope" NOT NULL,
    "ablation_config" TEXT NOT NULL,
    "sample_count" INTEGER NOT NULL,
    "metrics" JSONB NOT NULL,
    "per_condition_metrics" JSONB,
    "charts_data" JSONB,
    "duration_ms" INTEGER NOT NULL,
    "environment_meta" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_experiments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "benchmark_experiments_owner_id_idx"
    ON "benchmark_experiments"("owner_id");

CREATE INDEX IF NOT EXISTS "benchmark_experiments_dataset_scope_idx"
    ON "benchmark_experiments"("dataset_scope");

CREATE TABLE IF NOT EXISTS "ground_truth_annotations" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT,
    "image_hash_sha256" TEXT NOT NULL,
    "image_label" TEXT NOT NULL,
    "dataset_source" TEXT NOT NULL,
    "package_shape" "PackageShape" NOT NULL,
    "dimensions" JSONB NOT NULL,
    "panel_type" "PanelType" NOT NULL,
    "declarations" JSONB NOT NULL,
    "missing_fields" JSONB NOT NULL,
    "unreadable_fields" JSONB NOT NULL,
    "measured_font_heights_mm" JSONB,
    "prominence_labels" JSONB,
    "annotator_id" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ground_truth_annotations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ground_truth_annotations_owner_id_idx"
    ON "ground_truth_annotations"("owner_id");

CREATE INDEX IF NOT EXISTS "ground_truth_annotations_image_hash_sha256_idx"
    ON "ground_truth_annotations"("image_hash_sha256");

-- =============================================================================
--  Guarded Foreign Key Constraints
-- =============================================================================

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'package_surfaces_inspection_id_fkey') THEN
        ALTER TABLE "package_surfaces" ADD CONSTRAINT "package_surfaces_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'package_surfaces_uploaded_image_id_fkey') THEN
        ALTER TABLE "package_surfaces" ADD CONSTRAINT "package_surfaces_uploaded_image_id_fkey"
            FOREIGN KEY ("uploaded_image_id") REFERENCES "uploaded_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'declaration_observations_inspection_id_fkey') THEN
        ALTER TABLE "declaration_observations" ADD CONSTRAINT "declaration_observations_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'declaration_observations_package_surface_id_fkey') THEN
        ALTER TABLE "declaration_observations" ADD CONSTRAINT "declaration_observations_package_surface_id_fkey"
            FOREIGN KEY ("package_surface_id") REFERENCES "package_surfaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'declaration_observations_uploaded_image_id_fkey') THEN
        ALTER TABLE "declaration_observations" ADD CONSTRAINT "declaration_observations_uploaded_image_id_fkey"
            FOREIGN KEY ("uploaded_image_id") REFERENCES "uploaded_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'declaration_observations_surface_region_id_fkey') THEN
        ALTER TABLE "declaration_observations" ADD CONSTRAINT "declaration_observations_surface_region_id_fkey"
            FOREIGN KEY ("surface_region_id") REFERENCES "surface_regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'declaration_observations_correlation_group_id_fkey') THEN
        ALTER TABLE "declaration_observations" ADD CONSTRAINT "declaration_observations_correlation_group_id_fkey"
            FOREIGN KEY ("correlation_group_id") REFERENCES "evidence_correlation_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cross_panel_conflicts_inspection_id_fkey') THEN
        ALTER TABLE "cross_panel_conflicts" ADD CONSTRAINT "cross_panel_conflicts_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'capture_guidance_events_inspection_id_fkey') THEN
        ALTER TABLE "capture_guidance_events" ADD CONSTRAINT "capture_guidance_events_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'surface_regions_inspection_id_fkey') THEN
        ALTER TABLE "surface_regions" ADD CONSTRAINT "surface_regions_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'surface_regions_package_surface_id_fkey') THEN
        ALTER TABLE "surface_regions" ADD CONSTRAINT "surface_regions_package_surface_id_fkey"
            FOREIGN KEY ("package_surface_id") REFERENCES "package_surfaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'surface_regions_uploaded_image_id_fkey') THEN
        ALTER TABLE "surface_regions" ADD CONSTRAINT "surface_regions_uploaded_image_id_fkey"
            FOREIGN KEY ("uploaded_image_id") REFERENCES "uploaded_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'image_registration_transforms_inspection_id_fkey') THEN
        ALTER TABLE "image_registration_transforms" ADD CONSTRAINT "image_registration_transforms_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'image_registration_transforms_source_image_id_fkey') THEN
        ALTER TABLE "image_registration_transforms" ADD CONSTRAINT "image_registration_transforms_source_image_id_fkey"
            FOREIGN KEY ("source_image_id") REFERENCES "uploaded_images"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'image_registration_transforms_target_image_id_fkey') THEN
        ALTER TABLE "image_registration_transforms" ADD CONSTRAINT "image_registration_transforms_target_image_id_fkey"
            FOREIGN KEY ("target_image_id") REFERENCES "uploaded_images"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'local_calibration_records_inspection_id_fkey') THEN
        ALTER TABLE "local_calibration_records" ADD CONSTRAINT "local_calibration_records_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'local_calibration_records_uploaded_image_id_fkey') THEN
        ALTER TABLE "local_calibration_records" ADD CONSTRAINT "local_calibration_records_uploaded_image_id_fkey"
            FOREIGN KEY ("uploaded_image_id") REFERENCES "uploaded_images"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'detectability_maps_inspection_id_fkey') THEN
        ALTER TABLE "detectability_maps" ADD CONSTRAINT "detectability_maps_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'measurement_intervals_inspection_id_fkey') THEN
        ALTER TABLE "measurement_intervals" ADD CONSTRAINT "measurement_intervals_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_correlation_groups_inspection_id_fkey') THEN
        ALTER TABLE "evidence_correlation_groups" ADD CONSTRAINT "evidence_correlation_groups_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'capture_recommendations_inspection_id_fkey') THEN
        ALTER TABLE "capture_recommendations" ADD CONSTRAINT "capture_recommendations_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compliance_decision_evidence_inspection_id_fkey') THEN
        ALTER TABLE "compliance_decision_evidence" ADD CONSTRAINT "compliance_decision_evidence_inspection_id_fkey"
            FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compliance_decision_evidence_correlation_group_id_fkey') THEN
        ALTER TABLE "compliance_decision_evidence" ADD CONSTRAINT "compliance_decision_evidence_correlation_group_id_fkey"
            FOREIGN KEY ("correlation_group_id") REFERENCES "evidence_correlation_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compliance_decision_evidence_measurement_interval_id_fkey') THEN
        ALTER TABLE "compliance_decision_evidence" ADD CONSTRAINT "compliance_decision_evidence_measurement_interval_id_fkey"
            FOREIGN KEY ("measurement_interval_id") REFERENCES "measurement_intervals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
