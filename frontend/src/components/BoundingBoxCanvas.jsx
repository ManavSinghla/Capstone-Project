import React, { useState } from 'react';
import { Eye, EyeOff, ZoomIn, ZoomOut, Maximize2, Tag, AlertCircle } from './Icons';

export default function BoundingBoxCanvas({
  imageUrl,
  imageDimensions,
  textBlocks = [],
  selectedBlockId,
  onSelectBlock,
  hoveredFieldKey,
  isProcessing = false,
  ocrError = null,
}) {
  const [showBoxes, setShowBoxes] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [activeTooltip, setActiveTooltip] = useState(null);
  const [naturalSize, setNaturalSize] = useState(null);

  const sourceWidth = imageDimensions?.width || naturalSize?.width || 600;
  const sourceHeight = imageDimensions?.height || naturalSize?.height || 600;

  const getBoxColor = (block) => {
    const isSelected = selectedBlockId === block.id || (hoveredFieldKey && block.fieldKey === hoveredFieldKey);
    if (isSelected) {
      return {
        border: 'border-blue-600 ring-2 ring-blue-400',
        bg: 'bg-blue-500/25',
        badge: 'bg-blue-700 text-white',
      };
    }
    if (block.confidence < 0.8) {
      return {
        border: 'border-amber-500 hover:border-amber-600',
        bg: 'bg-amber-400/20 hover:bg-amber-400/35',
        badge: 'bg-amber-600 text-white',
      };
    }
    return {
      border: 'border-emerald-500 hover:border-emerald-600',
      bg: 'bg-emerald-400/15 hover:bg-emerald-400/30',
      badge: 'bg-emerald-700 text-white',
    };
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
      {/* Canvas Toolbar */}
      <div className="px-3 sm:px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-slate-700 font-semibold min-w-0">
          <Tag className="w-4 h-4 text-blue-600 shrink-0" />
          <span className="truncate">Interactive Bounding Box Canvas</span>
          <span className="text-[11px] font-normal text-slate-500 shrink-0">
            ({textBlocks.length} regions)
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={showBoxes ? 'Hide Bounding Boxes' : 'Show Bounding Boxes'}
            onClick={() => setShowBoxes(!showBoxes)}
            className={`min-w-[28px] min-h-[28px] p-1.5 rounded border transition-colors flex items-center justify-center cursor-pointer ${
              showBoxes
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
            title={showBoxes ? 'Hide Bounding Boxes' : 'Show Bounding Boxes'}
          >
            {showBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            aria-label="Zoom In"
            onClick={() => setZoomLevel((z) => Math.min(z + 0.25, 2.0))}
            className="min-w-[28px] min-h-[28px] p-1.5 rounded bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Zoom Out"
            onClick={() => setZoomLevel((z) => Math.max(z - 0.25, 0.75))}
            className="min-w-[28px] min-h-[28px] p-1.5 rounded bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Reset Zoom"
            onClick={() => setZoomLevel(1)}
            className="min-w-[28px] min-h-[28px] p-1.5 rounded bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
            title="Reset Zoom"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Responsive Viewport Area */}
      <div className="relative bg-slate-900/95 overflow-auto flex items-center justify-center p-3 sm:p-4 min-h-[300px] sm:min-h-[420px]">
        <div
          className="relative transition-transform duration-150 origin-center rounded-lg shadow-2xl overflow-hidden bg-slate-950 w-full max-w-[600px]"
          style={{
            transform: `scale(${zoomLevel})`,
            aspectRatio: `${sourceWidth} / ${sourceHeight}`,
          }}
        >
          {imageUrl ? (
            <img
              src={imageUrl}
              alt="Packaged Commodity Label"
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth && img.naturalHeight) {
                  setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
                }
              }}
              className="w-full h-full object-contain select-none pointer-events-none opacity-95"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 text-xs p-6 text-center">
              <span>No label photo loaded.</span>
              <span className="text-[11px] text-slate-500 mt-1">
                Upload a package image above or select a Demo Case from the top bar.
              </span>
            </div>
          )}

          {/* Processing Overlay */}
          {isProcessing && (
            <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-xs flex flex-col items-center justify-center text-white gap-2 z-20 p-4 text-center">
              <div className="w-8 h-8 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-semibold">Running OpenCV quality check & OCR extraction...</span>
            </div>
          )}

          {/* OCR Error Overlay */}
          {!isProcessing && ocrError && imageUrl && (
            <div className="absolute inset-x-3 bottom-3 bg-rose-950/90 border border-rose-500/60 text-rose-100 rounded-lg p-2.5 flex items-center gap-2 text-xs z-20">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="leading-snug">OCR failed for this image. Use Retry OCR or enter declarations manually.</span>
            </div>
          )}

          {/* Interactive Bounding Box Overlay */}
          {showBoxes &&
            !isProcessing &&
            textBlocks.map((block) => {
              const bb = block.bounding_box || { x_min: 0, y_min: 0, x_max: 100, y_max: 20 };
              const left = Math.max(0, Math.min(100, (bb.x_min / sourceWidth) * 100));
              const top = Math.max(0, Math.min(100, (bb.y_min / sourceHeight) * 100));
              const width = Math.max(4, Math.min(100 - left, ((bb.x_max - bb.x_min) / sourceWidth) * 100));
              const height = Math.max(3, Math.min(100 - top, ((bb.y_max - bb.y_min) / sourceHeight) * 100));

              const styleClasses = getBoxColor(block);

              return (
                <button
                  type="button"
                  key={block.id}
                  aria-label={`Select detected text block: ${block.text}`}
                  onClick={() => onSelectBlock && onSelectBlock(block)}
                  onMouseEnter={() => setActiveTooltip(block)}
                  onMouseLeave={() => setActiveTooltip(null)}
                  style={{
                    left: `${left}%`,
                    top: `${top}%`,
                    width: `${width}%`,
                    height: `${height}%`,
                  }}
                  className={`absolute border-2 rounded cursor-pointer transition-all text-left focus-visible:ring-2 focus-visible:ring-white ${styleClasses.border} ${styleClasses.bg}`}
                >
                  <span
                    className={`absolute -top-4 left-0 px-1 py-0.2 rounded text-[9px] font-bold tracking-tight shadow-xs ${styleClasses.badge}`}
                  >
                    {(block.confidence * 100).toFixed(0)}%
                  </span>
                </button>
              );
            })}

          {/* Active Hover Tooltip */}
          {activeTooltip && activeTooltip.bounding_box && (
            <div
              className="absolute z-30 pointer-events-none bg-slate-900/95 text-white p-2.5 rounded-lg shadow-xl border border-slate-700 text-xs max-w-xs"
              style={{
                left: `${Math.min((activeTooltip.bounding_box.x_min / sourceWidth) * 100 + 4, 55)}%`,
                top: `${Math.min((activeTooltip.bounding_box.y_max / sourceHeight) * 100 + 2, 80)}%`,
              }}
            >
              <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b border-slate-800">
                <span className="font-bold text-blue-400 capitalize">
                  {activeTooltip.fieldKey || 'Text Block'}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                    activeTooltip.confidence >= 0.8
                      ? 'bg-emerald-950 text-emerald-400'
                      : 'bg-amber-950 text-amber-400'
                  }`}
                >
                  {(activeTooltip.confidence * 100).toFixed(1)}% Confidence
                </span>
              </div>
              <p className="font-mono text-slate-200 text-[11px] leading-relaxed break-words">
                "{activeTooltip.text}"
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Legend Footer */}
      <div className="px-3 sm:px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 border border-emerald-600 inline-block" />
            <span>High Confidence (≥80%)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 border border-amber-600 inline-block" />
            <span>Low Confidence (Review)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-blue-600 border border-blue-700 inline-block" />
            <span>Selected / Overridden</span>
          </div>
        </div>
        <span className="hidden sm:inline">Click box to inspect field</span>
      </div>
    </div>
  );
}
