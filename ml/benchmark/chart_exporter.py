"""
chart_exporter.py — JSON, CSV, and Publication-Ready SVG/PNG Chart Exporter

Exports genuine benchmark & ablation outputs:
  - results/benchmark_summary.json
  - results/synthetic_results.json, simulated_results.json, real_world_results.json
  - results/ablation_comparison.csv
  - charts/*.svg (pure Python stdlib, always generated)
  - charts/*.png (rendered via Pillow when installed; graceful SVG-only fallback if absent)
"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Optional
from xml.sax.saxutils import escape

try:
    from PIL import Image, ImageDraw, ImageFont  # type: ignore

    HAS_PIL = True
except Exception:
    HAS_PIL = False


CONFIG_SHORT_LABELS: dict[str, str] = {
    "baseline": "Baseline",
    "ablation_no_detectability": "No Detect.",
    "ablation_no_negative_evidence": "No NegEvid",
    "ablation_no_adaptive_capture": "No Adapt.",
    "ablation_no_local_calibration": "No LocCal",
    "ablation_no_uncertainty": "No Uncert.",
    "ablation_no_correlation_fusion": "No CorrFus",
    "full_system": "Full System",
}

CSV_METRIC_COLUMNS: tuple[str, ...] = (
    "scope",
    "config",
    "status",
    "sampleCount",
    "ocrEngineMode",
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

# Colorblind-safe academic palette (blue, vermilion, bluish-green, amber, purple)
PALETTE = ("#1D4ED8", "#DC2626", "#059669", "#D97706", "#7C3AED")


def _short_cfg(cfg: str) -> str:
    return CONFIG_SHORT_LABELS.get(cfg, cfg[:12])


def _load_pil_font(size: int = 12) -> Any:
    if not HAS_PIL:
        return None
    for font_name in ("arial.ttf", "DejaVuSans.ttf", "segoeui.ttf"):
        try:
            return ImageFont.truetype(font_name, size)
        except Exception:
            continue
    return ImageFont.load_default()


def _render_grouped_bar_svg(
    *,
    title: str,
    subtitle: str,
    categories: list[str],
    series: list[tuple[str, list[Optional[float]], str]],
    y_max: float,
    y_unit: str,
    width: int = 980,
    height: int = 440,
) -> str:
    pad_l, pad_r, pad_t, pad_b = 76, 36, 78, 88
    plot_w = width - pad_l - pad_r
    plot_h = height - pad_t - pad_b
    n_cats = max(1, len(categories))
    n_ser = max(1, len(series))
    group_w = plot_w / n_cats
    bar_gap = 4
    bar_w = max(8.0, min(32.0, (group_w * 0.76 - bar_gap * (n_ser - 1)) / n_ser))

    parts: list[str] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#FFFFFF"/>',
        f'<text x="{pad_l}" y="30" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="700" fill="#0F172A">{escape(title)}</text>',
        f'<text x="{pad_l}" y="52" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#475569">{escape(subtitle)}</text>',
    ]

    # Legend (top-right)
    leg_x = width - pad_r - 10
    for s_idx in range(n_ser - 1, -1, -1):
        s_name, _, color = series[s_idx]
        est_w = max(90, len(s_name) * 7 + 26)
        leg_x -= est_w
        parts.append(f'<rect x="{leg_x}" y="22" width="12" height="12" rx="2" fill="{color}"/>')
        parts.append(
            f'<text x="{leg_x + 17}" y="32" font-family="Segoe UI, Arial, sans-serif" font-size="11" fill="#1E293B">{escape(s_name)}</text>'
        )

    # Horizontal gridlines & Y ticks
    n_ticks = 5
    for t_i in range(n_ticks + 1):
        frac = t_i / n_ticks
        val = frac * y_max
        y_pos = pad_t + plot_h - frac * plot_h
        parts.append(
            f'<line x1="{pad_l}" y1="{y_pos:.1f}" x2="{width - pad_r}" y2="{y_pos:.1f}" stroke="#E2E8F0" stroke-width="1"/>'
        )
        lbl = f"{val * 100:.0f}%" if y_unit == "%" else f"{val:.2f}"
        parts.append(
            f'<text x="{pad_l - 10}" y="{y_pos + 4:.1f}" font-family="Segoe UI, Arial, sans-serif" font-size="11" text-anchor="end" fill="#475569">{lbl}</text>'
        )

    # Axes
    parts.append(
        f'<line x1="{pad_l}" y1="{pad_t}" x2="{pad_l}" y2="{pad_t + plot_h}" stroke="#64748B" stroke-width="1.5"/>'
    )
    parts.append(
        f'<line x1="{pad_l}" y1="{pad_t + plot_h}" x2="{width - pad_r}" y2="{pad_t + plot_h}" stroke="#64748B" stroke-width="1.5"/>'
    )

    # Bars
    for c_idx, cat in enumerate(categories):
        gx = pad_l + c_idx * group_w
        total_bars_w = n_ser * bar_w + (n_ser - 1) * bar_gap
        start_x = gx + (group_w - total_bars_w) / 2.0

        for s_idx, (_, values, color) in enumerate(series):
            raw_val = values[c_idx] if c_idx < len(values) else None
            bx = start_x + s_idx * (bar_w + bar_gap)
            if raw_val is None:
                parts.append(
                    f'<text x="{bx + bar_w / 2:.1f}" y="{pad_t + plot_h - 6:.1f}" font-family="Segoe UI, Arial, sans-serif" font-size="9" text-anchor="middle" fill="#94A3B8">N/A</text>'
                )
                continue
            clamped = max(0.0, min(y_max, float(raw_val)))
            bh = (clamped / max(1e-9, y_max)) * plot_h
            by = pad_t + plot_h - bh
            parts.append(
                f'<rect x="{bx:.1f}" y="{by:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="3" fill="{color}"/>'
            )
            val_txt = f"{raw_val * 100:.0f}%" if y_unit == "%" else f"{raw_val:.2f}"
            parts.append(
                f'<text x="{bx + bar_w / 2:.1f}" y="{max(pad_t + 10, by - 5):.1f}" font-family="Segoe UI, Arial, sans-serif" font-size="9.5" font-weight="600" text-anchor="middle" fill="#0F172A">{val_txt}</text>'
            )

        # Category label
        cx = gx + group_w / 2.0
        parts.append(
            f'<text x="{cx:.1f}" y="{pad_t + plot_h + 22}" font-family="Segoe UI, Arial, sans-serif" font-size="11.5" font-weight="600" text-anchor="middle" fill="#1E293B">{escape(_short_cfg(cat))}</text>'
        )

    parts.append("</svg>")
    return "\n".join(parts)


def _render_grouped_bar_png(
    *,
    out_path: Path,
    title: str,
    subtitle: str,
    categories: list[str],
    series: list[tuple[str, list[Optional[float]], str]],
    y_max: float,
    y_unit: str,
    width: int = 980,
    height: int = 440,
) -> bool:
    if not HAS_PIL:
        return False
    img = Image.new("RGB", (width, height), "#FFFFFF")
    draw = ImageDraw.Draw(img)
    font_title = _load_pil_font(17)
    font_sub = _load_pil_font(12)
    font_lbl = _load_pil_font(11)
    font_val = _load_pil_font(10)

    pad_l, pad_r, pad_t, pad_b = 76, 36, 78, 88
    plot_w = width - pad_l - pad_r
    plot_h = height - pad_t - pad_b
    n_cats = max(1, len(categories))
    n_ser = max(1, len(series))
    group_w = plot_w / n_cats
    bar_gap = 4
    bar_w = max(8.0, min(32.0, (group_w * 0.76 - bar_gap * (n_ser - 1)) / n_ser))

    draw.text((pad_l, 18), title, fill="#0F172A", font=font_title)
    draw.text((pad_l, 42), subtitle, fill="#475569", font=font_sub)

    leg_x = width - pad_r - 10
    for s_idx in range(n_ser - 1, -1, -1):
        s_name, _, color = series[s_idx]
        est_w = max(95, len(s_name) * 7 + 26)
        leg_x -= est_w
        draw.rectangle([leg_x, 22, leg_x + 12, 34], fill=color)
        draw.text((leg_x + 16, 21), s_name, fill="#1E293B", font=font_lbl)

    for t_i in range(6):
        frac = t_i / 5.0
        val = frac * y_max
        y_pos = pad_t + plot_h - frac * plot_h
        draw.line([(pad_l, y_pos), (width - pad_r, y_pos)], fill="#E2E8F0", width=1)
        lbl = f"{val * 100:.0f}%" if y_unit == "%" else f"{val:.2f}"
        draw.text((pad_l - 42, y_pos - 6), lbl, fill="#475569", font=font_lbl)

    draw.line([(pad_l, pad_t), (pad_l, pad_t + plot_h)], fill="#64748B", width=2)
    draw.line([(pad_l, pad_t + plot_h), (width - pad_r, pad_t + plot_h)], fill="#64748B", width=2)

    for c_idx, cat in enumerate(categories):
        gx = pad_l + c_idx * group_w
        total_bars_w = n_ser * bar_w + (n_ser - 1) * bar_gap
        start_x = gx + (group_w - total_bars_w) / 2.0

        for s_idx, (_, values, color) in enumerate(series):
            raw_val = values[c_idx] if c_idx < len(values) else None
            bx = start_x + s_idx * (bar_w + bar_gap)
            if raw_val is None:
                continue
            clamped = max(0.0, min(y_max, float(raw_val)))
            bh = (clamped / max(1e-9, y_max)) * plot_h
            by = pad_t + plot_h - bh
            draw.rectangle([bx, by, bx + bar_w, pad_t + plot_h], fill=color)
            val_txt = f"{raw_val * 100:.0f}%" if y_unit == "%" else f"{raw_val:.2f}"
            draw.text((bx, max(pad_t + 2, by - 14)), val_txt, fill="#0F172A", font=font_val)

        cx = gx + group_w / 2.0
        short = _short_cfg(cat)
        draw.text((max(4, cx - len(short) * 3.2), pad_t + plot_h + 14), short, fill="#1E293B", font=font_lbl)

    img.save(out_path, format="PNG")
    return True


def _write_chart_pair(
    charts_dir: Path,
    stem: str,
    **kwargs: Any,
) -> list[str]:
    written: list[str] = []
    svg_str = _render_grouped_bar_svg(**kwargs)
    svg_path = charts_dir / f"{stem}.svg"
    svg_path.write_text(svg_str, encoding="utf-8")
    written.append(str(svg_path))

    png_path = charts_dir / f"{stem}.png"
    if _render_grouped_bar_png(out_path=png_path, **kwargs):
        written.append(str(png_path))
    return written


def export_benchmark_artifacts(
    summary: dict[str, Any],
    base_dir: Path,
) -> dict[str, Any]:
    """
    Export JSON results, ablation_comparison.csv, and SVG+PNG charts under `base_dir`.
    Returns manifest of generated file paths.
    """
    results_dir = base_dir / "results"
    charts_dir = base_dir / "charts"
    results_dir.mkdir(parents=True, exist_ok=True)
    charts_dir.mkdir(parents=True, exist_ok=True)

    exported_files: list[str] = []

    # 1. Summary & per-scope JSON files
    summary_path = results_dir / "benchmark_summary.json"
    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    exported_files.append(str(summary_path))

    scopes_dict = summary.get("scopes") or {}
    for scope_key, scope_payload in scopes_dict.items():
        sp = results_dir / f"{scope_key}_results.json"
        sp.write_text(
            json.dumps(
                {
                    "environmentMeta": summary.get("environmentMeta"),
                    **scope_payload,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        exported_files.append(str(sp))

    # 2. Ablation comparison CSV
    csv_path = results_dir / "ablation_comparison.csv"
    ocr_mode = (summary.get("environmentMeta") or {}).get("ocrEngineMode", "UNKNOWN")
    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(CSV_METRIC_COLUMNS))
        writer.writeheader()
        for scope_key, scope_payload in scopes_dict.items():
            ablations = scope_payload.get("ablations") or {}
            for cfg_name, cfg_payload in ablations.items():
                m = cfg_payload.get("metrics") or {}
                row = {
                    "scope": scope_key.upper(),
                    "config": cfg_name,
                    "status": cfg_payload.get("status", scope_payload.get("status")),
                    "sampleCount": cfg_payload.get("sampleCount", 0),
                    "ocrEngineMode": ocr_mode,
                }
                for col in CSV_METRIC_COLUMNS[5:]:
                    row[col] = m.get(col)
                writer.writerow(row)
    exported_files.append(str(csv_path))

    # 3. Charts (prefer synthetic scope if available, else simulated)
    chart_scope_key = "synthetic" if "synthetic" in scopes_dict else ("simulated" if "simulated" in scopes_dict else None)
    chart_files: list[str] = []
    if chart_scope_key:
        sc_data = scopes_dict[chart_scope_key]
        ablations = sc_data.get("ablations") or {}
        configs = list(ablations.keys())
        subtitle = (
            f"Scope: {chart_scope_key.upper()} (n={sc_data.get('sampleCount', 0)}) | "
            f"OCR Mode: {ocr_mode} | Authentic Node Compliance Engine"
        )

        def _vals(metric_key: str) -> list[Optional[float]]:
            out: list[Optional[float]] = []
            for c in configs:
                v = (ablations[c].get("metrics") or {}).get(metric_key)
                out.append(float(v) if v is not None else None)
            return out

        chart_files.extend(_write_chart_pair(
            charts_dir,
            "ablation_error_rates",
            title="Safety Error Rates Across Ablation Configurations (Lower is Better)",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("False Non-Compliance Rate", _vals("falseNonComplianceRate"), PALETTE[1]),
                ("False Missing Decl. Rate", _vals("falseMissingDeclarationRate"), PALETTE[3]),
            ],
            y_max=1.0,
            y_unit="%",
        ))

        chart_files.extend(_write_chart_pair(
            charts_dir,
            "ablation_extraction_f1",
            title="Extraction F1 & Missing Declaration Detection Precision/Recall",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("Extraction F1", _vals("extractionF1"), PALETTE[0]),
                ("Missing Det. Precision", _vals("missingDetectionPrecision"), PALETTE[2]),
                ("Missing Det. Recall", _vals("missingDetectionRecall"), PALETTE[4]),
            ],
            y_max=1.0,
            y_unit="%",
        ))

        mae_vals = [v for v in _vals("fontHeightMaeMm") if v is not None]
        mae_max = max(0.5, max(mae_vals) * 1.25) if mae_vals else 1.0
        chart_files.extend(_write_chart_pair(
            charts_dir,
            "font_mae_and_interval_coverage",
            title="Physical Font Height MAE (mm) & 95% Interval Coverage Rate",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("95% Interval Coverage", _vals("intervalCoverageRate"), PALETTE[2]),
                ("Detectability Acc.", _vals("detectabilityPredictionAccuracy"), PALETTE[0]),
            ],
            y_max=1.0,
            y_unit="%",
        ))
        chart_files.extend(_write_chart_pair(
            charts_dir,
            "font_height_mae_mm",
            title="Physical Character Height Error: MAE & RMSE (mm, Lower is Better)",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("Font Height MAE (mm)", _vals("fontHeightMaeMm"), PALETTE[0]),
                ("Font Height RMSE (mm)", _vals("fontHeightRmseMm"), PALETTE[1]),
            ],
            y_max=round(mae_max, 2),
            y_unit="mm",
        ))

        cap_vals = [v for v in _vals("avgCapturesPerInspection") if v is not None]
        cap_max = max(4.0, max(cap_vals) * 1.25) if cap_vals else 5.0
        chart_files.extend(_write_chart_pair(
            charts_dir,
            "capture_efficiency_and_review",
            title="Adaptive Capture Count, Manual Review Rate & Duplicate Sensitivity",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("Manual Review Rate", _vals("manualReviewRate"), PALETTE[3]),
                ("Duplicate Sensitivity", _vals("duplicateSensitivity"), PALETTE[1]),
                ("Surface Coverage Acc.", _vals("surfaceCoverageAccuracy"), PALETTE[2]),
            ],
            y_max=1.0,
            y_unit="%",
        ))

        chart_files.extend(_write_chart_pair(
            charts_dir,
            "condition_robustness",
            title="Per-Condition Robustness Across Glare, Blur & Curvature (Higher is Better)",
            subtitle=subtitle,
            categories=configs,
            series=[
                ("Glare Robustness", _vals("glareRobustness"), PALETTE[3]),
                ("Blur Robustness", _vals("blurRobustness"), PALETTE[0]),
                ("Curvature Robustness", _vals("curvatureRobustness"), PALETTE[2]),
            ],
            y_max=1.0,
            y_unit="%",
        ))

    exported_files.extend(chart_files)
    return {
        "resultsDir": str(results_dir),
        "chartsDir": str(charts_dir),
        "pilPngEnabled": HAS_PIL,
        "exportedFiles": exported_files,
        "chartFiles": chart_files,
    }
