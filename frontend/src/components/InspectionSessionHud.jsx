import React, { useState } from 'react';
import { Camera, UploadCloud, CheckCircle, AlertTriangle, ChevronDown, ChevronUp, ShieldCheck } from './Icons';
import {
  SESSION_STATUS_META,
  PIPELINE_STEPS_15,
  DECLARATION_LABELS,
} from '../services/clientComplianceEngine';

export default function InspectionSessionHud({
  inspectionId = null,
  sessionStatus = 'INSPECTION_IN_PROGRESS',
  captureBudget = 6,
  capturesUsed = 0,
  pipelineStep = 0,
  terminationReason = '',
  unresolvedDeclarations = [],
  captureRecommendations = [],
  dataSource = 'IDLE',
  isProcessing = false,
  isCompleting = false,
  onCaptureRecommendedUpload,
  onCaptureRecommendedCamera,
  onCompleteSession,
  onBudgetChange,
}) {
  const [showAllSteps, setShowAllSteps] = useState(false);

  if (!inspectionId && capturesUsed === 0 && dataSource === 'DEMO_PRESET') {
    return null;
  }

  const meta = SESSION_STATUS_META[sessionStatus] || SESSION_STATUS_META.INSPECTION_IN_PROGRESS;
  const safeBudget = Math.max(2, Math.min(20, Number(captureBudget || 6)));
  const safeUsed = Math.max(0, Number(capturesUsed || 0));
  const budgetPct = Math.min(100, Math.round((safeUsed / safeBudget) * 100));
  const safeStep = Math.max(0, Math.min(15, Number(pipelineStep || 0)));
  const topRec = Array.isArray(captureRecommendations) && captureRecommendations.length > 0
    ? captureRecommendations[0]
    : null;
  const isCompleted = sessionStatus === 'INSPECTION_COMPLETED';

  return (
    <section
      aria-label="Smart Inspection Session HUD"
      className="bg-white rounded-xl border border-slate-200 shadow-xs p-3.5 sm:p-4 flex flex-col gap-3"
    >
      {/* Top Status Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${meta.badgeClass}`}>
            <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
            {sessionStatus}
          </span>
          {inspectionId && (
            <span className="text-[11px] font-mono text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              Session: {inspectionId}
            </span>
          )}
          <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
            Step {safeStep}/15
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Configurable Capture Budget */}
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
            <label htmlFor="capture-budget-select" className="text-[11px] font-semibold text-slate-600">
              Budget:
            </label>
            <select
              id="capture-budget-select"
              aria-label="Configure capture budget"
              value={safeBudget}
              disabled={isProcessing || isCompleted}
              onChange={(e) => onBudgetChange?.(Number(e.target.value))}
              className="text-[11px] font-bold bg-white border border-slate-200 rounded px-1.5 py-0.5 text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              {[2, 3, 4, 5, 6, 8, 10, 12, 16, 20].map((b) => (
                <option key={b} value={b}>
                  {b} views
                </option>
              ))}
            </select>
          </div>

          {inspectionId && !isCompleted && onCompleteSession && (
            <button
              type="button"
              disabled={isProcessing || isCompleting}
              onClick={() => onCompleteSession(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer min-h-[28px]"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{isCompleting ? 'Completing...' : 'Complete Inspection'}</span>
            </button>
          )}

          {inspectionId && !isCompleted && unresolvedDeclarations.length > 0 && onCompleteSession && (
            <button
              type="button"
              disabled={isProcessing || isCompleting}
              onClick={() => onCompleteSession(true)}
              title="Finalize session while retaining unresolved items on audit record"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 disabled:opacity-50 transition-colors cursor-pointer min-h-[28px]"
            >
              Force Finalize
            </button>
          )}
        </div>
      </div>

      {/* Capture Budget Bar & 15-Step Pipeline Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="bg-slate-50 rounded-lg border border-slate-200/80 p-2.5">
          <div className="flex items-center justify-between text-[11px] mb-1">
            <span className="font-semibold text-slate-700">Capture Budget Utilization</span>
            <span className="font-mono font-bold text-slate-800">
              {safeUsed} / {safeBudget} captures
            </span>
          </div>
          <div
            className="w-full h-2 bg-slate-200 rounded-full overflow-hidden"
            role="progressbar"
            aria-valuenow={safeUsed}
            aria-valuemin={0}
            aria-valuemax={safeBudget}
            aria-label="Capture budget used"
          >
            <div
              className={`h-full transition-all duration-300 ${
                safeUsed >= safeBudget ? 'bg-rose-500' : budgetPct >= 75 ? 'bg-amber-500' : 'bg-blue-600'
              }`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          {terminationReason && (
            <p className="text-[11px] text-slate-600 mt-1.5 leading-snug">{terminationReason}</p>
          )}
        </div>

        <div className="bg-slate-50 rounded-lg border border-slate-200/80 p-2.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-700">
              15-Step Unified Inspection Pipeline
            </span>
            <button
              type="button"
              aria-expanded={showAllSteps}
              onClick={() => setShowAllSteps((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 cursor-pointer"
            >
              {showAllSteps ? 'Hide Steps' : 'View 15 Steps'}
              {showAllSteps ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex items-center gap-0.5 mt-2" aria-label={`Pipeline progress: ${safeStep} of 15 steps completed`}>
            {PIPELINE_STEPS_15.map((stepName, idx) => {
              const stepNum = idx + 1;
              const done = safeStep >= stepNum;
              return (
                <div
                  key={stepName}
                  title={`Step ${stepNum}: ${stepName}`}
                  className={`flex-1 h-2 rounded-xs ${done ? 'bg-emerald-500' : 'bg-slate-200'}`}
                />
              );
            })}
          </div>
          <p className="text-[10px] text-slate-500 mt-1">
            {safeStep > 0
              ? `Completed Steps 1–${safeStep} (${PIPELINE_STEPS_15[safeStep - 1] || 'Audit Report'})`
              : 'Awaiting initial capture to execute Steps 1–15'}
          </p>
        </div>
      </div>

      {showAllSteps && (
        <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5 pt-1 border-t border-slate-100 text-[10px]">
          {PIPELINE_STEPS_15.map((name, idx) => {
            const stepNum = idx + 1;
            const done = safeStep >= stepNum;
            return (
              <li
                key={name}
                className={`px-2 py-1 rounded border flex items-center gap-1.5 ${
                  done
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-semibold'
                    : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <span className="font-mono font-bold">{stepNum}.</span>
                <span className="truncate">{name}</span>
              </li>
            );
          })}
        </ol>
      )}

      {/* Adaptive Next-Capture Recommendation Card */}
      {topRec && !isCompleted && (
        <div className="rounded-lg bg-indigo-50/80 border border-indigo-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-indigo-700 text-white">
                {topRec.actionType}
              </span>
              <span className="text-xs font-bold text-indigo-950">
                Target: {topRec.targetPanel}
                {topRec.targetRegion ? ` · Cell (${topRec.targetRegion.row},${topRec.targetRegion.col})` : ''}
              </span>
              <span className="text-[11px] font-mono font-semibold text-indigo-800 bg-white px-1.5 py-0.5 rounded border border-indigo-200">
                Utility: {Number(topRec.utilityScore ?? 0).toFixed(2)}
              </span>
              <span
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                  topRec.geometryGuidanceType === 'METRIC_CALIBRATED'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {topRec.geometryGuidanceType === 'METRIC_CALIBRATED' ? 'Metric Pose Hint' : 'Qualitative Guidance'}
              </span>
            </div>
            <p className="text-xs text-indigo-950 leading-snug">{topRec.guidanceText}</p>
            {topRec.numericalPoseHint && (
              <p className="text-[10px] font-mono text-indigo-800">
                Pose hint: tilt {topRec.numericalPoseHint.tilt_deg}°, distance delta{' '}
                {topRec.numericalPoseHint.distance_delta_cm} cm
              </p>
            )}
            {Array.isArray(topRec.targetFields) && topRec.targetFields.length > 0 && (
              <p className="text-[10px] text-indigo-700">
                Targets: {topRec.targetFields.map((f) => DECLARATION_LABELS[f] || f).join(', ')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onCaptureRecommendedCamera && (
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onCaptureRecommendedCamera(topRec.targetPanel || 'BACK')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer min-h-[32px]"
              >
                <Camera className="w-3.5 h-3.5 text-emerald-400" />
                Capture Recommended View
              </button>
            )}
            {onCaptureRecommendedUpload && (
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onCaptureRecommendedUpload(topRec.targetPanel || 'BACK')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer min-h-[32px]"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload {topRec.targetPanel || 'View'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Unresolved Declarations Summary */}
      {unresolvedDeclarations.length > 0 && (
        <div className="rounded-lg bg-amber-50/70 border border-amber-200 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px] text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="font-semibold">Unresolved Items ({unresolvedDeclarations.length}):</span>
          <div className="flex flex-wrap gap-1">
            {unresolvedDeclarations.map((u, idx) => (
              <span
                key={`${u.fieldType}-${idx}`}
                className="px-1.5 py-0.5 rounded bg-white border border-amber-300 font-mono text-[10px] text-amber-900"
              >
                {DECLARATION_LABELS[u.fieldType] || u.fieldType}: {u.state}
              </span>
            ))}
          </div>
        </div>
      )}

      {sessionStatus === 'EVIDENCE_SUFFICIENT' && (
        <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center gap-2 text-xs text-emerald-900">
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>All mandatory statutory declarations and Rule 7 bounds have sufficient verified evidence.</span>
        </div>
      )}
    </section>
  );
}
