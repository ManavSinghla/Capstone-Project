import React, { useEffect, useRef, useState } from 'react';
import { Scale, AlertTriangle, FileText } from './Icons';
import { trapDialogFocusKeyDown } from '../services/clientComplianceEngine';

export default function PenaltyNoticeModal({
  isOpen,
  onClose,
  penaltyInfo,
  productName,
  inspectionId,
}) {
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!isOpen || !penaltyInfo) return undefined;
    previousFocusRef.current = document.activeElement;
    closeBtnRef.current?.focus();
    const onKeyDown = (e) => trapDialogFocusKeyDown(e, dialogRef.current, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, penaltyInfo, onClose]);

  if (!isOpen || !penaltyInfo) return null;

  const {
    statutorySection = 'Section 36(1) of Legal Metrology Act, 2009 (Jan Vishwas 2026)',
    penaltyLiability = {},
    noticeType = 'IMPROVEMENT_NOTICE_DRAFT',
    showCauseNoticeText = '',
  } = penaltyInfo;

  const handleCopy = () => {
    if (showCauseNoticeText) {
      navigator.clipboard.writeText(showCauseNoticeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handlePrint = () => {
    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write(`
        <html>
          <head>
            <title>Draft Legal Metrology Notice — ${inspectionId}</title>
            <style>
              body { font-family: monospace; white-space: pre-wrap; padding: 30px; font-size: 13px; line-height: 1.5; }
            </style>
          </head>
          <body>${showCauseNoticeText}</body>
        </html>
      `);
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Draft Statutory Notice and Penalty Reference"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-600 rounded-lg text-white">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide uppercase">
                Draft Statutory Notice & Penalty Reference (2026 Act)
              </h2>
              <p className="text-xs text-slate-300">
                {statutorySection}
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close statutory notice modal"
            className="text-slate-400 hover:text-white transition-colors p-1 rounded-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            ✕
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex flex-col gap-5">
          {/* Draft Disclaimer */}
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>DRAFT — Requires Authorized Officer Approval:</strong> Effective 1 May 2026 (Jan Vishwas Amendments), first-time Section 36(1) label lapses trigger an Improvement Notice rather than an immediate fine, and Section 48 compounding requires verified offence history &amp; officer determination.
            </div>
          </div>

          {/* Penalty Liability Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-amber-700 uppercase tracking-wider block">
                1st Offence (Sec. 36)
              </span>
              <span className="text-xs font-extrabold text-amber-900 mt-1.5 block leading-snug">
                {noticeType === 'PENALTY_NOTICE_DRAFT'
                  ? 'Sec. 36(2): Direct Penalty (Officer Review)'
                  : 'Improvement Notice / Warning'}
              </span>
              <span className="text-[10px] text-amber-700 mt-1 block">Eff. 1 May 2026</span>
            </div>

            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-rose-700 uppercase tracking-wider block">
                2nd / Subsequent (36(1))
              </span>
              <span className="text-sm font-extrabold text-rose-900 mt-1 block">
                Up to ₹{(penaltyLiability.secondOffenseMax || 500000).toLocaleString('en-IN')}
              </span>
              <span className="text-[10px] text-rose-600 block">
                Subsequent: {penaltyLiability.subsequentOffenseRange || '₹25L – ₹50L'}
              </span>
            </div>

            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-blue-700 uppercase tracking-wider block">
                Compounding (Sec. 48)
              </span>
              <span className="text-xs font-extrabold text-blue-900 mt-1.5 block leading-snug">
                Officer Verification Required
              </span>
              <span className="text-[10px] text-blue-600 mt-1 block">No Automated Fixed Fee</span>
            </div>
          </div>

          {/* Draft Notice Preview */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-blue-600" />
                Draft Statutory Notice ({productName})
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopy}
                  className="text-xs px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium transition-colors cursor-pointer"
                >
                  {copied ? 'Copied!' : 'Copy Draft'}
                </button>
                <button
                  onClick={handlePrint}
                  className="text-xs px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors cursor-pointer"
                >
                  Print Draft
                </button>
              </div>
            </div>

            <pre className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-[11px] font-mono text-slate-800 whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto shadow-inner">
              {showCauseNoticeText}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span>Decision-Support Draft · Legal Metrology Act 2009 (Amended 2026)</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-medium transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
