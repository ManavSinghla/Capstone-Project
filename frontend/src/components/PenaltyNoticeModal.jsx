import React, { useState } from 'react';
import { Scale, XCircle, CheckCircle, FileText } from './Icons';

export default function PenaltyNoticeModal({
  isOpen,
  onClose,
  penaltyInfo,
  productName,
  inspectionId,
}) {
  const [copied, setCopied] = useState(false);

  if (!isOpen || !penaltyInfo) return null;

  const {
    isViolating = false,
    violationsCount = 0,
    statutorySection = 'Section 36(1) of Legal Metrology Act, 2009',
    penaltyLiability = {},
    replyDueDate = '',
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
            <title>Statutory Show-Cause Notice — ${inspectionId}</title>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-600 rounded-lg text-white">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide uppercase">
                Statutory Penalties & Compounding Assessment
              </h2>
              <p className="text-xs text-slate-300">
                Legal Metrology Act, 2009 · Section 36(1) & Section 48
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors p-1 rounded-lg"
          >
            ✕
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex flex-col gap-5">
          {/* Penalty Liability Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-rose-700 uppercase tracking-wider block">
                1st Offence Max Fine
              </span>
              <span className="text-lg font-extrabold text-rose-900 mt-1 block">
                ₹{penaltyLiability.firstOffenseMax ? penaltyLiability.firstOffenseMax.toLocaleString('en-IN') : '25,000'}
              </span>
              <span className="text-[10px] text-rose-600">Sec. 36(1) LM Act</span>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-amber-700 uppercase tracking-wider block">
                2nd Offence Max Fine
              </span>
              <span className="text-lg font-extrabold text-amber-900 mt-1 block">
                ₹{penaltyLiability.secondOffenseMax ? penaltyLiability.secondOffenseMax.toLocaleString('en-IN') : '50,000'}
              </span>
              <span className="text-[10px] text-amber-600">Repeat Contravention</span>
            </div>

            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-center">
              <span className="text-[10px] font-bold text-blue-700 uppercase tracking-wider block">
                Compounding Fee (Sec. 48)
              </span>
              <span className="text-lg font-extrabold text-blue-900 mt-1 block">
                ₹{penaltyLiability.recommendedCompoundingFee ? penaltyLiability.recommendedCompoundingFee.toLocaleString('en-IN') : '15,000'}
              </span>
              <span className="text-[10px] text-blue-600">Pre-Trial Settlement</span>
            </div>
          </div>

          {/* Show-Cause Notice Preview */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-blue-600" />
                Auto-Drafted Statutory Show-Cause Notice (Form LM-SC-01)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopy}
                  className="px-2.5 py-1 text-xs font-semibold rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors"
                >
                  {copied ? '✓ Copied' : 'Copy Notice Text'}
                </button>
                <button
                  onClick={handlePrint}
                  className="px-2.5 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                >
                  Print Notice
                </button>
              </div>
            </div>

            <div className="bg-slate-900 text-slate-100 p-4 rounded-xl text-xs font-mono leading-relaxed max-h-64 overflow-y-auto whitespace-pre-wrap select-all border border-slate-800">
              {showCauseNoticeText}
            </div>
          </div>

          {/* Statutory Advisory */}
          <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200 text-xs text-slate-600 space-y-1">
            <span className="font-bold text-slate-800 block">Statutory Instructions for Enforcement Officers:</span>
            <p>
              1. Under Section 48 of the Legal Metrology Act, 2009, an offence compounded before or after the institution of prosecution results in no further proceedings against the compounding person/entity.
            </p>
            <p>
              2. Notice recipient is entitled to a 15-day statutory response window (Due: <span className="font-semibold text-slate-800">{replyDueDate}</span>) before prosecution is lodged before the Judicial Magistrate.
            </p>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white transition-colors"
          >
            Close Assessment
          </button>
        </div>
      </div>
    </div>
  );
}
