import React, { useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Scale,
  FileText,
} from './Icons';
import {
  classifyComplianceEvidenceTier,
  RULE_TO_FIELD_MAP,
  NEGATIVE_EVIDENCE_META,
} from '../services/clientComplianceEngine';

export default function ComplianceScorecard({
  evaluations = [],
  overallStatus = 'IDLE',
  dataSource = 'IDLE',
  ocrError = null,
  backendError = null,
  isEvaluating = false,
  onRetryOcr,
  canRetryOcr = false,
  onRetryEvaluation,
  onStartManualEntry,
  onExportPdf,
  isExportingPdf = false,
  canExportPdf = false,
  penaltyInfo = null,
  onOpenPenaltyModal = null,
  negativeEvidence = null,
  measurementIntervals = [],
}) {
  const [filter, setFilter] = useState('ALL');
  const [expandedCode, setExpandedCode] = useState(null);

  const passedCount = evaluations.filter((e) => e.status === 'COMPLIANT').length;
  const failedCount = evaluations.filter((e) => e.status === 'NON_COMPLIANT').length;
  const reviewCount = evaluations.filter((e) => e.status === 'NEEDS_REVIEW').length;
  const naCount = evaluations.filter((e) => e.status === 'NOT_APPLICABLE').length;

  const tierMap = {};
  let verifiedCount = 0;
  let estimatedCount = 0;
  let uncertainCount = 0;

  for (const ev of evaluations) {
    const info = classifyComplianceEvidenceTier(ev, negativeEvidence, measurementIntervals);
    tierMap[ev.ruleCode] = info;
    if (info.tier === 'VERIFIED') verifiedCount += 1;
    else if (info.tier === 'ESTIMATED') estimatedCount += 1;
    else uncertainCount += 1;
  }

  const filteredEvaluations = evaluations.filter((e) => {
    if (filter === 'ALL') return true;
    return e.status === filter;
  });

  const getStatusIcon = (status) => {
    switch (status) {
      case 'COMPLIANT':
        return <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />;
      case 'NON_COMPLIANT':
        return <XCircle className="w-4 h-4 text-rose-600 shrink-0" />;
      case 'NEEDS_REVIEW':
        return <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />;
      default:
        return <Scale className="w-4 h-4 text-slate-400 shrink-0" />;
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case 'COMPLIANT':
        return (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 whitespace-nowrap">
            COMPLIANT
          </span>
        );
      case 'NON_COMPLIANT':
        return (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200 whitespace-nowrap">
            NON-COMPLIANT
          </span>
        );
      case 'NEEDS_REVIEW':
        return (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 whitespace-nowrap">
            NEEDS REVIEW
          </span>
        );
      default:
        return (
          <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">
            N/A
          </span>
        );
    }
  };

  const getTierBadge = (tierInfo) => {
    if (!tierInfo) return null;
    if (tierInfo.tier === 'VERIFIED') {
      return (
        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
          Verified: {tierInfo.label}
        </span>
      );
    }
    if (tierInfo.tier === 'ESTIMATED') {
      return (
        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-800 border border-cyan-200">
          Estimated: {tierInfo.label}
        </span>
      );
    }
    return (
      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200">
        Uncertain: {tierInfo.label}
      </span>
    );
  };

  const bannerTheme = () => {
    if (overallStatus === 'COMPLIANT') return 'bg-emerald-500/10 border-emerald-200';
    if (overallStatus === 'NON_COMPLIANT') return 'bg-rose-500/10 border-rose-200';
    if (overallStatus === 'OCR_FAILED' || overallStatus === 'BACKEND_UNAVAILABLE' || overallStatus === 'EVALUATION_UNAVAILABLE') {
      return 'bg-rose-50 border-rose-200';
    }
    if (overallStatus === 'IDLE') return 'bg-slate-50 border-slate-200';
    return 'bg-amber-500/10 border-amber-200';
  };

  const bannerHeadline = () => {
    switch (overallStatus) {
      case 'COMPLIANT':
        return 'Label Fully Compliant';
      case 'NON_COMPLIANT':
        return 'Statutory Violation Identified';
      case 'NEEDS_REVIEW':
        return 'Manual Review Recommended';
      case 'OCR_FAILED':
        return 'OCR Extraction Failed';
      case 'EVALUATION_UNAVAILABLE':
      case 'BACKEND_UNAVAILABLE':
        return 'Authoritative Evaluation Unavailable';
      default:
        return 'Ready for Product Inspection';
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
      {/* Overall Scorecard Banner */}
      <div className={`px-4 sm:px-5 py-4 border-b ${bannerTheme()}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-[10px] font-bold tracking-wider uppercase text-slate-500">
              Audit Verdict · Legal Metrology Rules 2011
            </span>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight mt-0.5">
              {isEvaluating ? 'Evaluating against Legal Rules...' : bannerHeadline()}
            </h2>
          </div>
          {evaluations.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs px-2 py-0.5 rounded-md font-bold bg-white text-emerald-700 border border-emerald-200 shadow-xs">
                {passedCount} Passed
              </span>
              {failedCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-md font-bold bg-white text-rose-700 border border-rose-200 shadow-xs">
                  {failedCount} Failed
                </span>
              )}
              {reviewCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-md font-bold bg-white text-amber-700 border border-amber-200 shadow-xs">
                  {reviewCount} Review
                </span>
              )}
              {naCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-md font-bold bg-white text-slate-600 border border-slate-200 shadow-xs">
                  {naCount} N/A
                </span>
              )}
            </div>
          )}
        </div>

        {/* Epistemic Evidence Separation Summary */}
        {evaluations.length > 0 && (
          <div className="mt-2.5 pt-2 border-t border-slate-200/70 flex flex-wrap items-center gap-2 text-[10px]">
            <span className="font-semibold text-slate-600">Epistemic Evidence Split:</span>
            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
              {verifiedCount} Verified Results
            </span>
            <span className="px-2 py-0.5 rounded bg-cyan-50 text-cyan-800 border border-cyan-200 font-semibold">
              {estimatedCount} Estimated Measurements
            </span>
            <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 font-semibold">
              {uncertainCount} Uncertain / Unresolved
            </span>
          </div>
        )}
      </div>

      {/* Explicit Mode & Error Notices */}
      {dataSource === 'DEMO_PRESET' && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            <strong>Demo Mode:</strong> Displaying curated sample preset data. Select{' '}
            <em>Real Inspection</em> or drop a package photo to audit a real label.
          </span>
        </div>
      )}

      {dataSource === 'MOCK_OCR' && (
        <div className="px-4 py-2 bg-purple-50 border-b border-purple-200 text-xs text-purple-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-purple-600 shrink-0" />
          <span>
            <strong>Mock OCR Active:</strong> The OCR microservice returned deterministic test blocks (not real image text recognition).
          </span>
        </div>
      )}

      {ocrError && (
        <div role="alert" className="px-4 py-3 bg-rose-50 border-b border-rose-200 text-xs text-rose-900 space-y-2">
          <div className="flex items-start gap-2">
            <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <strong className="block font-semibold">OCR Extraction Failed</strong>
              <span className="text-[11px] text-rose-800">{ocrError}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-6">
            {canRetryOcr && onRetryOcr && (
              <button
                type="button"
                onClick={onRetryOcr}
                className="px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white font-semibold text-[11px] cursor-pointer"
              >
                Retry OCR
              </button>
            )}
            {onStartManualEntry && (
              <button
                type="button"
                onClick={onStartManualEntry}
                className="px-2.5 py-1 rounded bg-white hover:bg-rose-100 text-rose-800 border border-rose-300 font-semibold text-[11px] cursor-pointer"
              >
                Evaluate Manual Declarations
              </button>
            )}
          </div>
        </div>
      )}

      {backendError && (
        <div role="alert" className="px-4 py-3 bg-rose-50 border-b border-rose-200 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <strong className="block font-semibold">Backend Compliance Engine Offline</strong>
              <span className="text-[11px] text-rose-800">{backendError}</span>
            </div>
          </div>
          {onRetryEvaluation && (
            <button
              type="button"
              onClick={onRetryEvaluation}
              className="px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white font-semibold text-[11px] shrink-0 cursor-pointer"
            >
              Retry Evaluation
            </button>
          )}
        </div>
      )}

      {/* Filter Tabs */}
      <div className="px-4 sm:px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-700 flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          Rule-by-Rule Compliance Ledger
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {['ALL', 'COMPLIANT', 'NON_COMPLIANT', 'NEEDS_REVIEW'].map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => setFilter(t)}
              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer min-h-[26px] ${
                filter === t
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {/* Rules Evaluation List */}
      <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto p-2">
        {filteredEvaluations.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            {evaluations.length === 0
              ? 'No rule evaluation results available yet.'
              : `No rules match the "${filter.replace('_', ' ')}" filter.`}
          </div>
        ) : (
          filteredEvaluations.map((item) => {
            const isExpanded = expandedCode === item.ruleCode;
            const isRule7 = item.ruleCode === 'RULE_7_FONT_SIZE';
            const tierInfo = tierMap[item.ruleCode];
            const fieldKey = RULE_TO_FIELD_MAP[item.ruleCode];
            const neEntry = fieldKey && negativeEvidence ? negativeEvidence[fieldKey] : null;
            const neMeta = neEntry ? NEGATIVE_EVIDENCE_META[neEntry.state] : null;

            return (
              <div key={item.ruleCode} className="p-2.5 sm:p-3 rounded-lg hover:bg-slate-50 transition-colors">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpandedCode(isExpanded ? null : item.ruleCode)}
                  className="w-full text-left flex items-start justify-between gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="mt-0.5">{getStatusIcon(item.status)}</div>
                    <div className="min-w-0">
                      <h3 className="text-xs font-bold text-slate-800 leading-tight">
                        {item.title || item.ruleCode}
                      </h3>
                      <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                        {item.explanation}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px]">
                        {getTierBadge(tierInfo)}
                        {neEntry && (
                          <span className={`px-1.5 py-0.5 rounded border font-mono font-bold ${neMeta?.badgeClass || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                            {neEntry.state}
                          </span>
                        )}
                        {isRule7 && item.metadata && (
                          <>
                            <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
                              Required Min: {item.metadata.requiredMm ? `${item.metadata.requiredMm} mm` : 'N/A'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border font-semibold ${
                                item.metadata.observedMm
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              Measured: {item.metadata.observedMm ? `${item.metadata.observedMm} mm` : 'Unavailable (Manual Check)'}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 pl-1 shrink-0">
                    {getStatusBadge(item.status)}
                    <span className="text-slate-400">
                      {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="mt-2.5 pt-2.5 border-t border-slate-200/80 text-[11px] space-y-1.5 bg-slate-50/70 p-2.5 rounded-md">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-slate-600">
                      <span className="font-semibold">Legal Citation:</span>
                      <span className="font-mono text-blue-700 break-words">{item.legalCitation}</span>
                    </div>
                    {neEntry && (
                      <div className="text-slate-600 flex flex-wrap gap-3 font-mono text-[10px]">
                        <span>Coverage: {Math.round((neEntry.coverageCompleteness ?? 0) * 100)}%</span>
                        <span>Validated Detectability: {Math.round((neEntry.validatedDetectability ?? 0) * 100)}%</span>
                        <span>Sub-min Risk: {neEntry.belowThresholdRisk ? 'YES' : 'NO'}</span>
                      </div>
                    )}
                    {item.evidenceSnippet && (
                      <div className="text-slate-600">
                        <span className="font-semibold block">Extracted Evidence:</span>
                        <span className="font-mono bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-800 block mt-0.5 break-words">
                          "{item.evidenceSnippet}"
                        </span>
                      </div>
                    )}
                    {item.isProvisional && (
                      <div className="text-amber-700 bg-amber-50 p-1.5 rounded border border-amber-200 text-[10px]">
                        Rule marked provisional. Requires administrator gazette confirmation before issuing non-compliance.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Export Official PDF Memo Button & Statutory Penalties Notice */}
      <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {penaltyInfo?.isViolating && onOpenPenaltyModal && (
            <button
              type="button"
              onClick={onOpenPenaltyModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 shadow-xs transition-all cursor-pointer min-h-[32px]"
            >
              <Scale className="w-3.5 h-3.5 shrink-0" />
              Statutory Penalties (Sec. 36)
            </button>
          )}
          <span className="text-[11px] text-slate-500 font-medium">
            Official statutory report under Section 15 & 36 of Legal Metrology Act, 2009
          </span>
        </div>
        <button
          type="button"
          onClick={onExportPdf}
          disabled={isExportingPdf || !canExportPdf}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed shadow-xs transition-all cursor-pointer min-h-[32px]"
        >
          <FileText className="w-3.5 h-3.5 shrink-0" />
          {isExportingPdf ? 'Compiling PDF Memo...' : 'Export Official PDF Memo'}
        </button>
      </div>
    </div>
  );
}
