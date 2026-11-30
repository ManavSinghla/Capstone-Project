import React from 'react';
import { Box, AlertTriangle, CheckCircle, Scale } from './Icons';

export default function SlackFillCard({ slackFill = null }) {
  if (!slackFill) return null;

  const {
    packageVolumeCm3 = 0,
    commodityVolumeCm3 = 0,
    slackFillPercentage = 0,
    maxAllowableHeadspace = 35,
    slackFillVerdict = 'OPTIMAL_PACKAGING',
    shrinkflationRisk = 'LOW',
    isDeceptive = false,
    explanation = '',
  } = slackFill;

  const isExcessive = slackFillVerdict === 'EXCESSIVE_SLACK_FILL' || isDeceptive;
  const isModerate = slackFillVerdict === 'MODERATE_SLACK_FILL';

  const badgeColor = isExcessive
    ? 'bg-rose-100 text-rose-800 border-rose-200'
    : isModerate
    ? 'bg-amber-100 text-amber-800 border-amber-200'
    : 'bg-emerald-100 text-emerald-800 border-emerald-200';

  const riskBadgeColor =
    shrinkflationRisk === 'HIGH'
      ? 'bg-rose-600 text-white'
      : shrinkflationRisk === 'ELEVATED'
      ? 'bg-amber-500 text-white'
      : 'bg-emerald-600 text-white';

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-blue-50 text-blue-700 rounded-lg border border-blue-100">
            <Box className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 flex items-center gap-2">
              Slack-Fill & Shrinkflation Audit
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                Rule 5 & CPA 2019
              </span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Volumetric container density & deceptive headspace ratio
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badgeColor}`}>
            {slackFillVerdict.replace(/_/g, ' ')}
          </span>
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${riskBadgeColor}`}>
            Risk: {shrinkflationRisk}
          </span>
        </div>
      </div>

      {/* Volumetric Metrics Cards */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Package Volume</span>
          <span className="text-xs font-bold text-slate-800">{packageVolumeCm3.toFixed(1)} cm³</span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Commodity Vol.</span>
          <span className="text-xs font-bold text-slate-800">{commodityVolumeCm3.toFixed(1)} cm³</span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Empty Headspace</span>
          <span className={`text-xs font-extrabold ${isExcessive ? 'text-rose-600' : isModerate ? 'text-amber-600' : 'text-emerald-700'}`}>
            {slackFillPercentage}%
          </span>
        </div>
      </div>

      {/* Progress Bar of Slack-Fill */}
      <div className="space-y-1">
        <div className="flex justify-between text-[10px] text-slate-500">
          <span>Actual Headspace: {slackFillPercentage}%</span>
          <span>Legal Tolerance Threshold: {maxAllowableHeadspace}%</span>
        </div>
        <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex border border-slate-200">
          <div
            className={`h-full transition-all duration-300 ${
              isExcessive ? 'bg-rose-500' : isModerate ? 'bg-amber-500' : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, Math.max(5, slackFillPercentage))}%` }}
          />
        </div>
      </div>

      {/* Explanation Banner */}
      <div className={`p-2.5 rounded-lg text-[11px] leading-snug flex items-start gap-2 ${
        isExcessive
          ? 'bg-rose-50 text-rose-800 border border-rose-200'
          : isModerate
          ? 'bg-amber-50 text-amber-800 border border-amber-200'
          : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
      }`}>
        {isExcessive ? (
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
        ) : (
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
        )}
        <div>{explanation}</div>
      </div>
    </div>
  );
}
