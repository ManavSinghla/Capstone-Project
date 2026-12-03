import React from 'react';
import { Box, AlertTriangle, CheckCircle } from './Icons';

export default function SlackFillCard({ slackFill = null }) {
  if (!slackFill) return null;

  const {
    packageVolumeCm3 = 0,
    commodityVolumeCm3 = 0,
    slackFillPercentage = 0,
    maxAllowableHeadspace = 35,
    screeningVerdict = slackFill.slackFillVerdict || 'WITHIN_SCREENING_ESTIMATE',
    shrinkflationRisk = 'LOW',
    geometrySource = 'USER_DECLARED_DIMENSIONS',
    densityAssumptionNote = '',
    possibleFunctionalReasons = [],
    explanation = '',
  } = slackFill;

  const isElevated = screeningVerdict === 'ELEVATED_SCREENING_RISK' || screeningVerdict === 'EXCESSIVE_SLACK_FILL';
  const isModerate = screeningVerdict === 'MODERATE_SCREENING_RISK' || screeningVerdict === 'MODERATE_SLACK_FILL';
  const isUnavailable = screeningVerdict === 'SCREENING_UNAVAILABLE';

  const badgeColor = isElevated
    ? 'bg-rose-100 text-rose-800 border-rose-200'
    : isModerate || isUnavailable
    ? 'bg-amber-100 text-amber-800 border-amber-200'
    : 'bg-emerald-100 text-emerald-800 border-emerald-200';

  const riskBadgeColor =
    shrinkflationRisk === 'HIGH'
      ? 'bg-rose-600 text-white'
      : shrinkflationRisk === 'ELEVATED' || shrinkflationRisk === 'UNVERIFIED'
      ? 'bg-amber-500 text-white'
      : 'bg-emerald-600 text-white';

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-blue-50 text-blue-700 rounded-lg border border-blue-100">
            <Box className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 flex flex-wrap items-center gap-1.5">
              Volumetric Headspace Screening (Advisory)
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                Rule 23 · CPA 2019
              </span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Outer envelope estimate · Requires physical check for deceptive-package determination
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badgeColor}`}>
            {screeningVerdict.replace(/_/g, ' ')}
          </span>
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${riskBadgeColor}`}>
            Risk: {shrinkflationRisk}
          </span>
        </div>
      </div>

      {/* Volumetric Metrics Cards */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Envelope Vol.</span>
          <span className="text-xs font-bold text-slate-800">
            {packageVolumeCm3 ? `${packageVolumeCm3.toFixed(1)} cm³` : '—'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Est. Product Vol.</span>
          <span className="text-xs font-bold text-slate-800">
            {commodityVolumeCm3 ? `${commodityVolumeCm3.toFixed(1)} cm³` : '—'}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Est. Headspace</span>
          <span className={`text-xs font-extrabold ${isElevated ? 'text-rose-600' : isModerate ? 'text-amber-600' : 'text-emerald-700'}`}>
            {isUnavailable ? '—' : `${slackFillPercentage}%`}
          </span>
        </div>
      </div>

      {/* Progress Bar of Screening Headspace */}
      {!isUnavailable && maxAllowableHeadspace !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[10px] text-slate-500">
            <span>Est. Headspace: {slackFillPercentage}% ({geometrySource.replace(/_/g, ' ').toLowerCase()})</span>
            <span>Screening Reference Band: ~{maxAllowableHeadspace}%</span>
          </div>
          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex border border-slate-200">
            <div
              className={`h-full transition-all duration-300 ${
                isElevated ? 'bg-rose-500' : isModerate ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(5, slackFillPercentage))}%` }}
            />
          </div>
        </div>
      )}

      {/* Density & Functional Headspace Caveats */}
      {(densityAssumptionNote || possibleFunctionalReasons.length > 0) && (
        <div className="text-[10px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 space-y-0.5">
          {densityAssumptionNote && <div><strong>Density basis:</strong> {densityAssumptionNote}</div>}
          {possibleFunctionalReasons.length > 0 && (
            <div><strong>Possible functional headspace:</strong> {possibleFunctionalReasons.join('; ')}</div>
          )}
        </div>
      )}

      {/* Explanation Banner */}
      <div className={`p-2.5 rounded-lg text-[11px] leading-snug flex items-start gap-2 ${
        isElevated
          ? 'bg-rose-50 text-rose-800 border border-rose-200'
          : isModerate || isUnavailable
          ? 'bg-amber-50 text-amber-800 border border-amber-200'
          : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
      }`}>
        {isElevated || isModerate || isUnavailable ? (
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        ) : (
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
        )}
        <div>{explanation}</div>
      </div>
    </div>
  );
}
