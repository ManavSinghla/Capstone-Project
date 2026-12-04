"""
run_benchmarks.py — CLI Entrypoint for M5 Benchmarking & Ablation Suite

Integrates seamlessly with:
  - Standalone reproducible execution:
      py ml/benchmark/run_benchmarks.py --scope all
  - Express backend (`backend/src/services/benchmark.service.js`):
      py ml/benchmark/run_benchmarks.py --scope synthetic|simulated|real_world --json-stdout --ablation <cfg>

Strictly separates SYNTHETIC, SIMULATED, and REAL_WORLD evaluations and never fabricates
metrics or real-world scores when ground-truth annotations are absent.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Optional

BENCHMARK_DIR = Path(__file__).resolve().parent
if str(BENCHMARK_DIR) not in sys.path:
    sys.path.insert(0, str(BENCHMARK_DIR))

from ablation_runner import (  # noqa: E402
    ALL_CONFIGS,
    DEFAULT_ANNOTATIONS_DIR,
    normalize_config_name,
    run_ablation_suite,
)
from chart_exporter import export_benchmark_artifacts  # noqa: E402


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run reproducible Legal Metrology Detectability & Negative-Evidence Benchmarks."
    )
    parser.add_argument(
        "--scope",
        default="all",
        choices=["synthetic", "simulated", "real_world", "all"],
        help="Benchmark scope to execute (default: all).",
    )
    parser.add_argument(
        "--configs",
        nargs="+",
        default=None,
        help="Ablation configs to run (default: all 8 configs).",
    )
    parser.add_argument(
        "--ablation",
        default=None,
        help="Single ablation config alias (used by Express benchmark.service.js).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Deterministic PRNG seed (default: 42).",
    )
    parser.add_argument(
        "--sample-limit",
        type=int,
        default=None,
        help="Optional maximum number of cases per scope.",
    )
    parser.add_argument(
        "--output-dir",
        default=None,
        help="Output directory for results/ and charts/ (default: ml/benchmark).",
    )
    parser.add_argument(
        "--annotations-dir",
        default=str(DEFAULT_ANNOTATIONS_DIR),
        help="Directory containing real-world GroundTruthAnnotation JSON files.",
    )
    parser.add_argument(
        "--json-stdout",
        action="store_true",
        help="Emit full benchmark JSON payload directly to stdout.",
    )
    parser.add_argument(
        "--no-charts",
        action="store_true",
        help="Skip writing results/charts files to disk.",
    )
    parser.add_argument(
        "--force-optical-model",
        action="store_true",
        help="Force SYNTHETIC_OPTICAL_MODEL even if PaddleOCR is installed.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)

    scopes = ["synthetic", "simulated", "real_world"] if args.scope == "all" else [args.scope]

    if args.configs:
        raw_cfgs: list[str] = []
        for item in args.configs:
            raw_cfgs.extend([p.strip() for p in item.split(",") if p.strip()])
        configs = [normalize_config_name(c) for c in raw_cfgs]
    elif args.ablation:
        configs = [normalize_config_name(args.ablation)]
    else:
        configs = list(ALL_CONFIGS)

    summary = run_ablation_suite(
        scopes=scopes,
        configs=configs,
        seed=args.seed,
        sample_limit=args.sample_limit,
        annotations_dir=Path(args.annotations_dir),
        force_optical_model=args.force_optical_model,
    )

    # Avoid clobbering the full 8-config artifacts when invoked for a single-config API run
    should_export = (not args.no_charts) and (
        args.output_dir is not None or not (args.json_stdout and args.ablation)
    )
    export_manifest = None
    if should_export:
        out_dir = Path(args.output_dir) if args.output_dir else BENCHMARK_DIR
        export_manifest = export_benchmark_artifacts(summary, out_dir)
        summary["exportManifest"] = export_manifest

    if args.json_stdout:
        sys.stdout.write(json.dumps(summary) + "\n")
        return 0

    env_meta = summary["environmentMeta"]
    print(f"Benchmark completed in {env_meta['totalDurationMs']} ms | OCR Mode: {env_meta['ocrEngineMode']}")
    for sk, sp in summary["scopes"].items():
        print(f"\n=== Scope: {sk.upper()} (status={sp['status']}, n={sp['sampleCount']}) ===")
        if sp["status"] == "NO_REAL_WORLD_ANNOTATIONS_YET":
            print("  No real-world GroundTruthAnnotation records found yet (0 fabricated metrics).")
            continue
        for cfg_name, cfg_res in (sp.get("ablations") or {}).items():
            m = cfg_res.get("metrics") or {}
            print(
                f"  {cfg_name:30s} | F1={m.get('extractionF1')} | "
                f"FNC={m.get('falseNonComplianceRate')} | FMD={m.get('falseMissingDeclarationRate')} | "
                f"MAE={m.get('fontHeightMaeMm')}mm | IntCov={m.get('intervalCoverageRate')} | "
                f"Caps={m.get('avgCapturesPerInspection')} | DupSens={m.get('duplicateSensitivity')}"
            )
    if export_manifest:
        print(f"\nExported {len(export_manifest['exportedFiles'])} files to {export_manifest['resultsDir']} & {export_manifest['chartsDir']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
