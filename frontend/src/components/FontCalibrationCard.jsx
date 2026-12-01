import React from 'react';
import { AlertTriangle, CheckCircle, Scale } from './Icons';

export default function FontCalibrationCard({ fontCalibration = null, rule7Evaluation = null }) {
  if (!fontCalibration) return null;

  const {
    is_calibrated = false,
    calibration_method = 'UNCALIBRATED',
    pixels_per_mm = null,
    min_statutory_font_mm = null,
    statutory_measurements = [],
  } = fontCalibration;

  const requiredMm = rule7Evaluation?.metadata?.requiredMm ?? null;
  const isPassing =
    is_calibrated &&
    min_statutory_font_mm !== null &&
    requiredMm !== null &&
    min_statutory_font_mm >= requiredMm;
  const isFailing =
    is_calibrated &&
    min_statutory_font_mm !== null &&
    requiredMm !== null &&
    min_statutory_font_mm < requiredMm;

  const methodLabel =
    calibration_method === 'ARUCO_MARKER'
      ? 'ArUco Fiducial Marker'
      : calibration_method === 'PACKAGE_CONTOUR'
      ? 'Package Contour Geometry'
      : 'Uncalibrated Background';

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
              CV Scale Calibration: <strong>{methodLabel}</strong>
            </p>
          </div>
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusBadge}`}>
          {isFailing
            ? 'BELOW RULE 7 MIN'
            : isPassing
            ? 'MEETS RULE 7 MIN'
            : 'NEEDS CALIBRATION'}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Optical Scale</span>
          <span className="text-xs font-bold text-slate-800">
            {pixels_per_mm ? `${pixels_per_mm} px/mm` : 'Unavailable'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Measured Min Height</span>
          <span
            className={`text-xs font-extrabold ${
              isFailing ? 'text-rose-600' : isPassing ? 'text-emerald-700' : 'text-amber-600'
            }`}
          >
            {min_statutory_font_mm !== null ? `${min_statutory_font_mm.toFixed(2)} mm` : '—'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Rule 7 Required</span>
          <span className="text-xs font-bold text-slate-800">
            {requiredMm !== null ? `≥ ${requiredMm.toFixed(1)} mm` : '—'}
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
            No ArUco scale marker or clean package silhouette boundary detected. Place the full package on a contrasting surface or include a 20 mm ArUco fiducial marker for exact millimetre verification.
          </div>
        </div>
      ) : (
        <div
          className={`p-2.5 rounded-lg text-[11px] flex items-start gap-2 border ${
            isFailing
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
          }`}
        >
          {isFailing ? (
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          )}
          <div>
            {isFailing
              ? `Smallest statutory declaration (${min_statutory_font_mm?.toFixed(2)} mm) is below the ${requiredMm?.toFixed(1)} mm minimum required by Rule 7 Table-I.`
              : `Measured statutory typography (${min_statutory_font_mm?.toFixed(2)} mm) satisfies Rule 7 Table-I (≥ ${requiredMm?.toFixed(1)} mm).`}
          </div>
        </div>
      )}
    </div>
  );
}
