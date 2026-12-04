import React from 'react';
import { AlertTriangle, CheckCircle, Scale } from './Icons';

export default function FontCalibrationCard({
  fontCalibration = null,
  rule7Evaluation = null,
  measurementIntervals = [],
}) {
  const minInterval =
    (Array.isArray(measurementIntervals) ? measurementIntervals : []).find(
      (m) => m.fieldType === 'min_statutory'
    ) || null;

  if (!fontCalibration && !minInterval) return null;

  const is_calibrated = Boolean(
    minInterval ? minInterval.isValid : fontCalibration?.is_calibrated
  );
  const calibration_method =
    minInterval?.calibrationMethod || fontCalibration?.calibration_method || 'UNCALIBRATED';
  const pixels_per_mm = fontCalibration?.pixels_per_mm ?? null;
  const min_statutory_font_mm =
    minInterval?.isValid && minInterval.estimatedMm != null
      ? Number(minInterval.estimatedMm)
      : fontCalibration?.is_calibrated && fontCalibration?.min_statutory_font_mm != null
      ? Number(fontCalibration.min_statutory_font_mm)
      : null;
  const statutory_measurements = fontCalibration?.statutory_measurements || [];

  const requiredMm = minInterval?.requiredMinMm ?? rule7Evaluation?.metadata?.requiredMm ?? null;
  const verdict = minInterval?.verdict || rule7Evaluation?.status || null;

  const isPassing =
    is_calibrated &&
    (verdict === 'COMPLIANT' ||
      (!minInterval &&
        min_statutory_font_mm !== null &&
        requiredMm !== null &&
        min_statutory_font_mm >= requiredMm));
  const isFailing =
    is_calibrated &&
    (verdict === 'NON_COMPLIANT' ||
      (!minInterval &&
        min_statutory_font_mm !== null &&
        requiredMm !== null &&
        min_statutory_font_mm < requiredMm));

  const methodLabel =
    calibration_method === 'ARUCO_MARKER'
      ? 'ArUco Fiducial Marker'
      : calibration_method === 'PLANAR_HOMOGRAPHY'
      ? 'Planar Contour Homography'
      : calibration_method === 'CYLINDRICAL_RECTIFICATION'
      ? 'Cylindrical Surface Rectification'
      : calibration_method === 'PACKAGE_CONTOUR'
      ? 'Package Contour Geometry'
      : 'Uncalibrated (No Reliable Scale)';

  const statusBadge = isFailing
    ? 'bg-rose-100 text-rose-800 border-rose-200'
    : isPassing
    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
    : 'bg-amber-100 text-amber-800 border-amber-200';

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-cyan-50 text-cyan-700 rounded-lg border border-cyan-100">
            <Scale className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 flex flex-wrap items-center gap-1.5">
              Physical Font-Size Metrology
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-cyan-50 text-cyan-800 border border-cyan-200">
                Rule 7 · Table-I
              </span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Local Calibration: <strong>{methodLabel}</strong>
            </p>
          </div>
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusBadge}`}>
          {isFailing
            ? 'BELOW RULE 7 MIN'
            : isPassing
            ? 'MEETS RULE 7 MIN'
            : is_calibrated
            ? 'INTERVAL OVERLAP / REVIEW'
            : 'NEEDS CALIBRATION'}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Optical Scale</span>
          <span className="text-xs font-bold text-slate-800">
            {pixels_per_mm ? `${pixels_per_mm} px/mm` : is_calibrated ? 'Local Grid' : 'Unavailable'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">
            {minInterval?.isValid ? '95% CI Estimate' : 'Measured Min Height'}
          </span>
          <span
            className={`text-xs font-extrabold ${
              isFailing ? 'text-rose-600' : isPassing ? 'text-emerald-700' : 'text-amber-600'
            }`}
          >
            {is_calibrated && min_statutory_font_mm !== null
              ? minInterval?.isValid && minInterval.uncertaintyMm != null
                ? `${min_statutory_font_mm.toFixed(2)} ± ${Number(minInterval.uncertaintyMm).toFixed(2)} mm`
                : `${min_statutory_font_mm.toFixed(2)} mm`
              : '— (Uncalibrated)'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Rule 7 Required</span>
          <span className="text-xs font-bold text-slate-800">
            {requiredMm !== null ? `≥ ${Number(requiredMm).toFixed(1)} mm` : '—'}
          </span>
        </div>
      </div>

      {is_calibrated && statutory_measurements.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {statutory_measurements.slice(0, 6).map((m, idx) => {
            const tooSmall = requiredMm !== null && m.height_mm < requiredMm;
            return (
              <span
                key={`${m.field}-${idx}`}
                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  tooSmall
                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                    : 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                {m.field}: {m.height_mm.toFixed(2)} mm ({m.glyph_height_px}px)
              </span>
            );
          })}
        </div>
      )}

      {!is_calibrated ? (
        <div className="p-2.5 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 text-[11px] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            No valid ArUco scale marker or clean package silhouette calibration detected. Measurements are withheld
            (never fabricated) and Rule 7 routes safely to manual verification.
          </div>
        </div>
      ) : (
        <div
          className={`p-2.5 rounded-lg text-[11px] flex items-start gap-2 border ${
            isFailing
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : isPassing
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-amber-50 text-amber-900 border-amber-200'
          }`}
        >
          {isPassing ? (
            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <div>
            {isFailing
              ? `Measured interval upper bound is below the ${requiredMm?.toFixed(1)} mm minimum required by Rule 7 Table-I.`
              : isPassing
              ? `Measured statutory typography (${min_statutory_font_mm?.toFixed(2)} mm) satisfies Rule 7 Table-I (≥ ${requiredMm?.toFixed(1)} mm).`
              : `Confidence interval [${minInterval?.lowerBoundMm?.toFixed(2) ?? '—'}, ${minInterval?.upperBoundMm?.toFixed(2) ?? '—'}] mm overlaps the statutory threshold or requires inter-view review.`}
          </div>
        </div>
      )}
    </div>
  );
}
