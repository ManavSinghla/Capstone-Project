import React from 'react';
import { Scale, AlertTriangle, CheckCircle, XCircle } from './Icons';
import { computeUncertaintyBarGeometry, DECLARATION_LABELS } from '../services/clientComplianceEngine';

export default function MeasurementUncertaintyCard({
  measurementIntervals = [],
  localCalibrations = [],
}) {
  if (!Array.isArray(measurementIntervals) || measurementIntervals.length === 0) {
    return null;
  }

  const minInterval =
    measurementIntervals.find((m) => m.fieldType === 'min_statutory') || measurementIntervals[0];
  const validIntervals = measurementIntervals.filter((m) => m.isValid && m.upperBoundMm != null);
  const maxUpper = validIntervals.reduce((mx, m) => Math.max(mx, Number(m.upperBoundMm || 0)), 0);
  const maxReq = measurementIntervals.reduce((mx, m) => Math.max(mx, Number(m.requiredMinMm || 0)), 0);
  const sharedScaleMax = Number(Math.max(maxUpper * 1.2, maxReq * 1.35, 3.5).toFixed(2));

  const renderVerdictBadge = (verdict, isValid) => {
    if (!isValid) {
      return (
        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
          UNCALIBRATED · NEEDS REVIEW
        </span>
      );
    }
    if (verdict === 'COMPLIANT') {
      return (
        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
          COMPLIANT
        </span>
      );
    }
    if (verdict === 'NON_COMPLIANT') {
      return (
        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
          NON-COMPLIANT
        </span>
      );
    }
    return (
      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
        NEEDS REVIEW
      </span>
    );
  };

  return (
    <section
      aria-label="Physical Measurement Uncertainty Intervals"
      className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-cyan-50 text-cyan-700 rounded-lg border border-cyan-100">
            <Scale className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
              Measurement Uncertainty Intervals (95% CI)
            </h3>
            <p className="text-[11px] text-slate-500">
              {minInterval?.estimationMethod || 'MONTE_CARLO_1000'} · Calibration:{' '}
              <strong>{minInterval?.calibrationMethod || 'UNCALIBRATED'}</strong>
            </p>
          </div>
        </div>
        {minInterval && renderVerdictBadge(minInterval.verdict, minInterval.isValid)}
      </div>

      {/* Inconsistent Inter-View Warning */}
      {minInterval?.consistencyFlag === 'INCONSISTENT_CALIBRATION' && (
        <div role="alert" className="rounded-lg bg-rose-50 border border-rose-200 p-2.5 flex items-start gap-2 text-[11px] text-rose-900">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <strong>Inter-View Calibration Discrepancy Flagged:</strong> Independent views disagree beyond z &gt; 2.5
            (consistency score: {minInterval.interViewConsistencyScore ?? '—'}). Routed to NEEDS_REVIEW.
          </div>
        </div>
      )}

      {/* Uncalibrated Warning (Zero Fabricated Numbers) */}
      {minInterval && !minInterval.isValid && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 flex items-start gap-2 text-[11px] text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <strong>No Valid Physical Calibration:</strong> Physical millimetre intervals are not fabricated when ArUco
            marker or reliable package contour scale is unavailable. Rule 7 routes safely to NEEDS_REVIEW.
          </div>
        </div>
      )}

      {/* Interval Error Bars */}
      <div className="space-y-2.5">
        {measurementIntervals.slice(0, 7).map((mi, idx) => {
          const geom = computeUncertaintyBarGeometry(mi, sharedScaleMax);
          const isMinStat = mi.fieldType === 'min_statutory';
          const label = isMinStat
            ? `Governing Min (${mi.governingField ? DECLARATION_LABELS[mi.governingField] || mi.governingField : 'All Fields'})`
            : DECLARATION_LABELS[mi.fieldType] || mi.fieldType;

          return (
            <div
              key={`${mi.fieldType}-${idx}`}
              className={`p-2.5 rounded-lg border ${
                isMinStat ? 'bg-slate-50 border-slate-300' : 'bg-white border-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mb-1.5">
                <span className={`font-bold ${isMinStat ? 'text-slate-900' : 'text-slate-700'}`}>
                  {label}
                </span>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  {geom.isValid ? (
                    <span className="text-slate-800">
                      <strong>{Number(mi.estimatedMm).toFixed(2)}</strong> ±{' '}
                      {Number(mi.uncertaintyMm ?? 0).toFixed(2)} mm{' '}
                      <span className="text-slate-500">
                        [{Number(mi.lowerBoundMm).toFixed(2)}, {Number(mi.upperBoundMm).toFixed(2)}]
                      </span>
                    </span>
                  ) : (
                    <span className="text-amber-700 font-semibold">Uncalibrated (— mm)</span>
                  )}
                  {renderVerdictBadge(mi.verdict, mi.isValid)}
                </div>
              </div>

              {/* Visual Interval Track */}
              <div className="relative h-5 bg-slate-100 rounded border border-slate-200 overflow-hidden">
                {/* Statutory Threshold Line */}
                {geom.thresholdPct != null && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-slate-900 z-10"
                    style={{ left: `${geom.thresholdPct}%` }}
                    title={`Rule 7 Table-I Minimum: ${mi.requiredMinMm} mm`}
                  />
                )}

                {geom.isValid && (
                  <>
                    {/* Confidence Interval Range Bar */}
                    <div
                      className={`absolute top-1.5 bottom-1.5 rounded-full ${
                        mi.verdict === 'COMPLIANT'
                          ? 'bg-emerald-400/80 border border-emerald-600'
                          : mi.verdict === 'NON_COMPLIANT'
                          ? 'bg-rose-400/80 border border-rose-600'
                          : 'bg-amber-400/85 border border-amber-600'
                      }`}
                      style={{
                        left: `${geom.lowerPct}%`,
                        width: `${Math.max(2, geom.upperPct - geom.lowerPct)}%`,
                      }}
                    />
                    {/* Point Estimate Marker */}
                    <div
                      className="absolute top-1 bottom-1 w-1 rounded bg-slate-950 z-10"
                      style={{ left: `calc(${geom.estPct}% - 2px)` }}
                    />
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 mt-1 text-[10px] text-slate-500">
                <span>
                  Consistency: <strong>{mi.consistencyFlag || 'SINGLE_VIEW'}</strong>
                  {mi.interViewConsistencyScore != null
                    ? ` (${Math.round(mi.interViewConsistencyScore * 100)}%)`
                    : ''}
                </span>
                <span>
                  Rule 7 Threshold:{' '}
                  <strong>{mi.requiredMinMm != null ? `${Number(mi.requiredMinMm).toFixed(1)} mm` : 'N/A'}</strong>
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Evidence Sources & Per-View Local Calibration Summary */}
      {localCalibrations.length > 0 && (
        <div className="pt-2 border-t border-slate-100">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1.5">
            Local Calibration &amp; Evidence Sources
          </span>
          <div className="flex flex-wrap gap-1.5">
            {localCalibrations.map((cal, idx) => (
              <span
                key={`${cal.imageId || idx}`}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono ${
                  cal.is_valid
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                {cal.is_valid ? (
                  <CheckCircle className="w-3 h-3 text-emerald-600" />
                ) : (
                  <XCircle className="w-3 h-3 text-amber-600" />
                )}
                {cal.panelType || `View ${idx + 1}`}: {cal.method}
                {cal.global_px_per_mm ? ` (${Number(cal.global_px_per_mm).toFixed(1)} px/mm)` : ''}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
