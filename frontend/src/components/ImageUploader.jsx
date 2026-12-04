import React, { useRef, useState } from 'react';
import { UploadCloud, ImageIcon, Box, AlertCircle, Camera } from './Icons';
import { calculateClientPdpArea } from '../services/clientComplianceEngine';

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/tiff'];
const MAX_SIZE_BYTES = 15 * 1024 * 1024;

const PANEL_OPTIONS = [
  { id: 'AUTO', label: 'Auto-ID' },
  { id: 'PDP', label: 'PDP (Front)' },
  { id: 'BACK', label: 'Back' },
  { id: 'SIDE_LEFT', label: 'Side L' },
  { id: 'SIDE_RIGHT', label: 'Side R' },
  { id: 'TOP', label: 'Top' },
  { id: 'BOTTOM', label: 'Bottom' },
];

export default function ImageUploader({
  onImageSelected,
  dimensions,
  onDimensionsChange,
  packageShape,
  onPackageShapeChange,
  isProcessing,
  dimensionError,
  selectedPanelType = 'PDP',
  onPanelTypeChange,
  capturedPanels = [],
  recommendedPanel = null,
  hasActiveSession = false,
  onResetSession,
  onOpenCamera,
  fileInputRef: externalFileInputRef,
}) {
  const internalFileInputRef = useRef(null);
  const fileInputRef = externalFileInputRef || internalFileInputRef;
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileError, setFileError] = useState(null);

  const pdpArea = calculateClientPdpArea(packageShape, dimensions);
  const circVal = Number(dimensions?.circumference_cm || 0);
  const approxDiameter = circVal > 0 ? (circVal / Math.PI).toFixed(2) : null;

  const validateAndSelect = (fileList) => {
    setFileError(null);
    const files = Array.from(fileList || []).slice(0, 6);
    if (files.length === 0 || isProcessing) return;

    for (const file of files) {
      if (!ALLOWED_TYPES.includes(file.type)) {
        setFileError(`Unsupported file type "${file.type || 'unknown'}". Allowed: JPEG, PNG, WebP, TIFF.`);
        return;
      }
      if (file.size === 0) {
        setFileError('Selected file is empty (0 bytes).');
        return;
      }
      if (file.size > MAX_SIZE_BYTES) {
        setFileError(`File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds 15 MB limit.`);
        return;
      }
    }

    onImageSelected(files.length === 1 ? files[0] : files, selectedPanelType);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (isProcessing) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      validateAndSelect(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    // Reset value so re-selecting the same file after an error still fires onChange
    e.target.value = '';
    if (files.length > 0) {
      validateAndSelect(files);
    }
  };

  const handleDimNumber = (key, rawValue) => {
    if (rawValue === '') {
      const nextDims = { ...dimensions };
      if (packageShape === 'OTHER') {
        delete nextDims[key];
      } else {
        nextDims[key] = 0;
      }
      onDimensionsChange(nextDims);
      return;
    }
    const parsed = parseFloat(rawValue);
    onDimensionsChange({
      ...dimensions,
      [key]: Number.isNaN(parsed) ? 0 : parsed,
    });
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
          <UploadCloud className="w-4 h-4 text-blue-600 shrink-0" />
          1. Packaging Image & Geometry
        </h2>
        <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
          JPEG, PNG, WebP, TIFF (≤15MB)
        </span>
      </div>

      {/* Panel Selector for Multi-Surface Capture */}
      <div className="mb-3">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <span className="text-[11px] font-semibold text-slate-600">
            Target Package Surface:
          </span>
          {hasActiveSession && onResetSession && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={onResetSession}
              className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 underline cursor-pointer disabled:opacity-50"
            >
              Start New Package
            </button>
          )}
        </div>
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
          {PANEL_OPTIONS.map((opt) => {
            const isSelected = selectedPanelType === opt.id;
            const isCaptured = opt.id !== 'AUTO' && capturedPanels.includes(opt.id);
            const isRecommended = recommendedPanel === opt.id && !isCaptured;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={isProcessing}
                onClick={() => onPanelTypeChange?.(opt.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition-all cursor-pointer truncate ${
                  isSelected
                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                    : isRecommended
                    ? 'bg-indigo-50 text-indigo-800 border-indigo-300 ring-1 ring-indigo-300'
                    : isCaptured
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {opt.label}{isCaptured ? ' ✓' : ''}
              </button>
            );
          })}
        </div>
      </div>

      {/* Drag & Drop Area */}
      <button
        type="button"
        disabled={isProcessing}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isProcessing) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        onClick={() => !isProcessing && fileInputRef.current?.click()}
        aria-label="Upload packaged commodity image"
        className={`w-full relative border-2 border-dashed rounded-xl p-4 text-center transition-all duration-150 flex flex-col items-center justify-center focus-visible:ring-2 focus-visible:ring-blue-500 focus:outline-none ${
          isProcessing
            ? 'border-blue-300 bg-blue-50/40 cursor-wait opacity-80'
            : isDragOver
            ? 'border-blue-500 bg-blue-50/50 cursor-pointer'
            : 'border-slate-300 hover:border-slate-400 bg-slate-50/60 cursor-pointer'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/tiff"
          className="hidden"
          disabled={isProcessing}
          onChange={handleFileChange}
        />

        <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mb-2">
          <ImageIcon className="w-5 h-5" />
        </div>
        <p className="text-xs font-semibold text-slate-700">
          {isProcessing ? (
            'Running OCR extraction (waking free-tier container if idle)...'
          ) : hasActiveSession ? (
            <>
              Add <span className="text-blue-600">{selectedPanelType}</span> photo to active inspection or{' '}
              <span className="text-blue-600 underline">browse</span>
            </>
          ) : (
            <>
              Drop package photo(s) here or <span className="text-blue-600 underline">browse</span>
            </>
          )}
        </p>
        <p className="text-[11px] text-slate-500 mt-0.5">
          {hasActiveSession
            ? 'New panels reconcile automatically across PDP, Back & Side surfaces'
            : 'Upload 1 panel now or select multiple surfaces together (flat & well-lit)'}
        </p>
      </button>

      {onOpenCamera && (
        <button
          type="button"
          disabled={isProcessing}
          onClick={onOpenCamera}
          className="mt-2.5 w-full py-2 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <Camera className="w-4 h-4 text-emerald-400" />
          <span>Open Live Pose Camera (Auto-Capture {selectedPanelType})</span>
        </button>
      )}

      {fileError && (
        <div role="alert" className="mt-2.5 flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{fileError}</span>
        </div>
      )}

      {/* Package Geometry & Dimensions Inputs */}
      <div className="mt-4 pt-4 border-t border-slate-100">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
            <Box className="w-3.5 h-3.5 text-slate-500" />
            Package Shape & Dimensions
          </span>
          <div className="text-[11px] text-slate-500 flex items-center gap-1">
            <span>PDP Area:</span>
            <span
              className={`font-bold px-1.5 py-0.5 rounded border ${
                pdpArea
                  ? 'text-blue-700 bg-blue-50 border-blue-200'
                  : 'text-amber-700 bg-amber-50 border-amber-200'
              }`}
            >
              {pdpArea
                ? `${pdpArea} cm²`
                : packageShape === 'OTHER'
                ? 'Optional / Unmeasurable (Rule 7 -> Review)'
                : 'Enter valid dimensions'}
            </span>
          </div>
        </div>

        {/* Shape Toggle */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-3">
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => onPackageShapeChange('RECTANGULAR')}
            className={`py-1.5 px-2 text-xs font-medium rounded-lg border transition-all min-h-[32px] cursor-pointer disabled:opacity-50 ${
              packageShape === 'RECTANGULAR'
                ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Rectangular Box / Pouch
          </button>
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => onPackageShapeChange('CYLINDRICAL')}
            className={`py-1.5 px-2 text-xs font-medium rounded-lg border transition-all min-h-[32px] cursor-pointer disabled:opacity-50 ${
              packageShape === 'CYLINDRICAL'
                ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Cylindrical Can / Bottle
          </button>
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => onPackageShapeChange('OTHER')}
            className={`py-1.5 px-2 text-xs font-medium rounded-lg border transition-all min-h-[32px] cursor-pointer disabled:opacity-50 ${
              packageShape === 'OTHER'
                ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Other / Irregular Shape
          </button>
        </div>

        {/* Dynamic Dimension Fields */}
        {packageShape === 'OTHER' ? (
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label htmlFor="dim-other-pdp" className="block text-[10px] text-slate-500 mb-0.5">
                  Explicit PDP Area (cm²)
                </label>
                <input
                  id="dim-other-pdp"
                  type="number"
                  min="0.01"
                  step="0.5"
                  placeholder="Optional"
                  value={dimensions.pdpAreaSqCm ?? ''}
                  onChange={(e) => handleDimNumber('pdpAreaSqCm', e.target.value)}
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="dim-other-height" className="block text-[10px] text-slate-500 mb-0.5">
                  Envelope Height (cm)
                </label>
                <input
                  id="dim-other-height"
                  type="number"
                  min="0"
                  step="0.5"
                  placeholder="Optional"
                  value={dimensions.height_cm ?? ''}
                  onChange={(e) => handleDimNumber('height_cm', e.target.value)}
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="dim-other-width" className="block text-[10px] text-slate-500 mb-0.5">
                  Envelope Width (cm)
                </label>
                <input
                  id="dim-other-width"
                  type="number"
                  min="0"
                  step="0.5"
                  placeholder="Optional"
                  value={dimensions.width_cm ?? ''}
                  onChange={(e) => handleDimNumber('width_cm', e.target.value)}
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              Irregular packaging uses explicit PDP area or bounding envelope (H×W) when measurable; otherwise Rule 7 safely routes to <strong>NEEDS_REVIEW</strong> without fabricating area.
            </p>
          </div>
        ) : packageShape === 'RECTANGULAR' ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label htmlFor="dim-height" className="block text-[10px] text-slate-500 mb-0.5">
                Height (cm) *
              </label>
              <input
                id="dim-height"
                type="number"
                min="0.1"
                step="0.5"
                value={dimensions.height_cm || ''}
                onChange={(e) => handleDimNumber('height_cm', e.target.value)}
                className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="dim-width" className="block text-[10px] text-slate-500 mb-0.5">
                Width (cm) *
              </label>
              <input
                id="dim-width"
                type="number"
                min="0.1"
                step="0.5"
                value={dimensions.width_cm || ''}
                onChange={(e) => handleDimNumber('width_cm', e.target.value)}
                className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="dim-depth" className="block text-[10px] text-slate-500 mb-0.5">
                Depth (cm)
              </label>
              <input
                id="dim-depth"
                type="number"
                min="0"
                step="0.5"
                value={dimensions.depth_cm ?? ''}
                onChange={(e) => handleDimNumber('depth_cm', e.target.value)}
                className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="dim-cyl-height" className="block text-[10px] text-slate-500 mb-0.5">
                  Height (cm) *
                </label>
                <input
                  id="dim-cyl-height"
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={dimensions.height_cm || ''}
                  onChange={(e) => handleDimNumber('height_cm', e.target.value)}
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="dim-cyl-circ" className="block text-[10px] text-slate-500 mb-0.5">
                  Circumference (cm) *
                </label>
                <input
                  id="dim-cyl-circ"
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={dimensions.circumference_cm || ''}
                  onChange={(e) => handleDimNumber('circumference_cm', e.target.value)}
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                />
              </div>
            </div>
            {approxDiameter && (
              <p className="text-[11px] text-slate-500">
                Calculated diameter: <strong className="text-slate-700">{approxDiameter} cm</strong> (PDP = 0.4 × H × C)
              </p>
            )}
          </div>
        )}

        {dimensionError && (
          <p role="alert" className="mt-2 text-[11px] text-rose-600 font-medium">
            {dimensionError}
          </p>
        )}
      </div>
    </div>
  );
}
