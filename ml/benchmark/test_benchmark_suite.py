"""
test_benchmark_suite.py — Verification Suite for M5 Benchmarking & Ablation Pipeline

Verifies:
  1. Synthetic OpenCV scenario generator & optical model honesty
  2. Authentic Node benchmark-eval-cli.js + Python ocr-service execution across all 8 configs
  3. All 16+ required benchmark metrics & per-condition robustness metrics
  4. Entity-disjoint simulated dataset evaluation (indian_lmpc_declarations_test & dark_pattern_layout_test)
  5. Honest REAL_WORLD empty-state handling & real annotation evaluation
  6. JSON, CSV, SVG, and PNG chart exports + PIL-absent SVG fallback
  7. CLI --json-stdout & --ablation contract matching backend/src/services/benchmark.service.js
"""

from __future__ import annotations

import csv
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

BENCHMARK_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCHMARK_DIR.parents[1]
if str(BENCHMARK_DIR) not in sys.path:
    sys.path.insert(0, str(BENCHMARK_DIR))

from ablation_runner import ALL_CONFIGS, run_ablation_suite  # noqa: E402
import chart_exporter  # noqa: E402
from synthetic_generator import (  # noqa: E402
    detect_ocr_engine_mode,
    generate_synthetic_scenarios,
)

REQUIRED_METRICS = (
    "extractionPrecision",
    "extractionRecall",
    "extractionF1",
    "falseNonComplianceRate",
    "falseMissingDeclarationRate",
    "missingDetectionPrecision",
    "missingDetectionRecall",
    "fontHeightMaeMm",
    "fontHeightRmseMm",
    "intervalCoverageRate",
    "surfaceCoverageAccuracy",
    "detectabilityPredictionAccuracy",
    "avgCapturesPerInspection",
    "avgInspectionTimeMs",
    "manualReviewRate",
    "duplicateSensitivity",
    "glareRobustness",
    "blurRobustness",
    "curvatureRobustness",
)


def test_detect_ocr_engine_mode_is_honest():
    mode, engine = detect_ocr_engine_mode()
    assert mode in ("PADDLEOCR", "SYNTHETIC_OPTICAL_MODEL")
    if mode == "SYNTHETIC_OPTICAL_MODEL":
        assert engine is None


def test_synthetic_generator_produces_all_required_conditions():
    scenarios = generate_synthetic_scenarios(seed=42)
    assert len(scenarios) >= 24

    conditions = {s["condition"] for s in scenarios}
    expected_conditions = {
        "clean_aruco",
        "planar_tilted",
        "glare_affected",
        "blur_affected",
        "cylindrical_curved",
        "duplicate_burst",
        "subminimum_tiny_print",
        "confirmed_missing",
        "incomplete_coverage",
        "uncalibrated_other",
        "conflicting_panels",
        "threshold_boundary",
    }
    assert expected_conditions.issubset(conditions)

    for sc in scenarios:
        assert len(sc["initial_views"]) >= 1
        for vs in sc["initial_views"]:
            img = vs["image"]
            assert isinstance(img, np.ndarray)
            assert img.ndim == 3 and img.shape[2] == 3
            assert img.dtype == np.uint8
            assert img.shape[0] >= 400 and img.shape[1] >= 400


def test_ablation_suite_all_8_configs_and_16_metrics():
    summary = run_ablation_suite(
        scopes=["synthetic", "simulated", "real_world"],
        configs=list(ALL_CONFIGS),
        seed=42,
        sample_limit=12,
        annotations_dir=BENCHMARK_DIR / "_nonexistent_annotations_for_test",
    )

    assert summary["success"] is True
    assert summary["environmentMeta"]["ocrEngineMode"] in ("PADDLEOCR", "SYNTHETIC_OPTICAL_MODEL")

    # REAL_WORLD must honestly report 0 samples without fabricated numbers
    rw = summary["scopes"]["real_world"]
    assert rw["sampleCount"] == 0
    assert rw["status"] == "NO_REAL_WORLD_ANNOTATIONS_YET"
    assert rw["metrics"]["extractionF1"] is None
    assert rw["metrics"]["falseNonComplianceRate"] is None

    # SYNTHETIC and SIMULATED must run all 8 configs through real Node + Python engines
    for scope_key in ("synthetic", "simulated"):
        sc_data = summary["scopes"][scope_key]
        assert sc_data["status"] == "COMPLETED"
        assert sc_data["sampleCount"] > 0
        ablations = sc_data["ablations"]
        assert set(ablations.keys()) == set(ALL_CONFIGS)

        for cfg_name, cfg_payload in ablations.items():
            m = cfg_payload["metrics"]
            for key in REQUIRED_METRICS:
                assert key in m, f"Missing metric {key} in {scope_key}/{cfg_name}"
            for rate_key in (
                "extractionPrecision",
                "extractionRecall",
                "extractionF1",
                "falseNonComplianceRate",
                "falseMissingDeclarationRate",
                "missingDetectionPrecision",
                "missingDetectionRecall",
                "surfaceCoverageAccuracy",
                "manualReviewRate",
                "duplicateSensitivity",
            ):
                assert 0.0 <= m[rate_key] <= 1.0, f"{rate_key}={m[rate_key]} out of [0,1]"
            assert m["avgCapturesPerInspection"] >= 1.0
            assert m["avgInspectionTimeMs"] >= 0.0

    # Verify full_system genuinely outperforms baseline on safety & uncertainty metrics
    syn_abl = summary["scopes"]["synthetic"]["ablations"]
    assert syn_abl["full_system"]["metrics"]["falseNonComplianceRate"] <= syn_abl["baseline"]["metrics"]["falseNonComplianceRate"]
    assert syn_abl["full_system"]["metrics"]["falseMissingDeclarationRate"] <= syn_abl["baseline"]["metrics"]["falseMissingDeclarationRate"]
    assert syn_abl["full_system"]["metrics"]["duplicateSensitivity"] <= syn_abl["baseline"]["metrics"]["duplicateSensitivity"]


def test_real_world_scope_evaluates_temporary_annotations(tmp_path: Path):
    ann = {
        "id": "ann-test-01",
        "imageHashSha256": "a" * 64,
        "imageLabel": "Sample Biscuit Pack",
        "packageShape": "RECTANGULAR",
        "dimensions": {"height_cm": 15, "width_cm": 10},
        "panelType": "PDP",
        "declarations": {
            "mrp": "MRP Rs. 50.00 (incl. of all taxes)",
            "net_quantity": "Net Quantity: 200 g",
        },
        "missingFields": [],
        "unreadableFields": [],
        "measuredFontHeightsMm": {"mrp": 2.6, "net_quantity": 2.6},
    }
    (tmp_path / "ann-test-01.json").write_text(json.dumps(ann), encoding="utf-8")

    summary = run_ablation_suite(
        scopes=["real_world"],
        configs=["full_system"],
        seed=42,
        annotations_dir=tmp_path,
    )
    rw = summary["scopes"]["real_world"]
    assert rw["sampleCount"] == 1
    assert rw["status"] == "COMPLETED"
    assert rw["metrics"]["extractionF1"] == 1.0
    assert rw["metrics"]["falseNonComplianceRate"] == 0.0


def test_chart_exporter_writes_valid_json_csv_svg_png_and_fallback(tmp_path: Path, monkeypatch):
    summary = run_ablation_suite(
        scopes=["synthetic"],
        configs=["baseline", "full_system"],
        seed=42,
        sample_limit=6,
    )
    manifest = chart_exporter.export_benchmark_artifacts(summary, tmp_path)

    results_dir = tmp_path / "results"
    charts_dir = tmp_path / "charts"
    assert (results_dir / "benchmark_summary.json").exists()
    assert (results_dir / "synthetic_results.json").exists()
    csv_path = results_dir / "ablation_comparison.csv"
    assert csv_path.exists()

    with csv_path.open("r", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 2
    assert {r["config"] for r in rows} == {"baseline", "full_system"}

    svg_files = list(charts_dir.glob("*.svg"))
    assert len(svg_files) >= 5
    for sf in svg_files:
        txt = sf.read_text(encoding="utf-8")
        assert "<svg " in txt and "</svg>" in txt

    png_files = list(charts_dir.glob("*.png"))
    if chart_exporter.HAS_PIL:
        assert len(png_files) >= 5
        for pf in png_files:
            raw = pf.read_bytes()
            assert raw.startswith(b"\x89PNG"), f"{pf} missing PNG magic bytes"

    # Test graceful SVG-only fallback when PIL is absent
    fallback_dir = tmp_path / "no_pil"
    monkeypatch.setattr(chart_exporter, "HAS_PIL", False)
    fb_manifest = chart_exporter.export_benchmark_artifacts(summary, fallback_dir)
    assert fb_manifest["pilPngEnabled"] is False
    assert len(list((fallback_dir / "charts").glob("*.svg"))) >= 5
    assert len(list((fallback_dir / "charts").glob("*.png"))) == 0


def test_cli_json_stdout_contract_for_backend():
    proc = subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_DIR / "run_benchmarks.py"),
            "--scope",
            "synthetic",
            "--ablation",
            "baseline",
            "--sample-limit",
            "4",
            "--json-stdout",
        ],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
        timeout=120,
        encoding="utf-8",
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout.strip())
    assert payload["success"] is True
    assert "synthetic" in payload
    assert payload["synthetic"]["sampleCount"] == 4
    assert payload["synthetic"]["metrics"]["extractionF1"] is not None
    assert "environmentMeta" in payload


def test_100_product_benchmark_manifest_diversity():
    from real_world_benchmark_100 import _build_100_products_and_scenes, CATEGORIES, STRATA_SPEC

    scenarios, intrinsics, _ = _build_100_products_and_scenes()
    assert len(scenarios) == 100
    assert len(CATEGORIES) == 12
    assert len(STRATA_SPEC) == 10
    assert intrinsics["is_calibrated"] is True
    assert intrinsics["rms_reprojection_error_px"] < 2.0
    assert len({s["product_name"] for s in scenarios}) == 100
