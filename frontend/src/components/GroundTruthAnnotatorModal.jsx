import React, { useEffect, useRef, useState, useCallback } from 'react';
import { listAnnotations, createAnnotation, deleteAnnotation } from '../services/api';
import { STATUTORY_DECLARATION_FIELDS, DECLARATION_LABELS, trapDialogFocusKeyDown } from '../services/clientComplianceEngine';
import { Tag, XCircle, AlertTriangle, CheckCircle } from './Icons';

async function computeFileSha256Hex(file) {
  const buf = await file.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic digest if WebCrypto is unavailable in non-HTTPS contexts
  const bytes = new Uint8Array(buf);
  let h1 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return `fallback-${h1.toString(16).padStart(8, '0')}-${bytes.length}`;
}

export default function GroundTruthAnnotatorModal({ isOpen, onClose }) {
  const [annotations, setAnnotations] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const [imageLabel, setImageLabel] = useState('');
  const [imageHashSha256, setImageHashSha256] = useState('');
  const [datasetSource, setDatasetSource] = useState('REAL_COMMODITY_PHOTO');
  const [packageShape, setPackageShape] = useState('RECTANGULAR');
  const [panelType, setPanelType] = useState('PDP');
  const [heightCm, setHeightCm] = useState('15');
  const [widthCm, setWidthCm] = useState('10');
  const [circumferenceCm, setCircumferenceCm] = useState('20');
  const [pdpAreaSqCm, setPdpAreaSqCm] = useState('');
  const [declarationsMap, setDeclarationsMap] = useState({});
  const [missingFields, setMissingFields] = useState([]);
  const [unreadableFields, setUnreadableFields] = useState([]);
  const [fontHeightsMap, setFontHeightsMap] = useState({});
  const [lowProminence, setLowProminence] = useState(false);
  const [glareAffected, setGlareAffected] = useState(false);
  const [shadowAffected, setShadowAffected] = useState(false);
  const [notes, setNotes] = useState('');

  const closeBtnRef = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAnnotations();
      setAnnotations(Array.isArray(res.annotations) ? res.annotations : []);
    } catch (err) {
      setError(err.message || 'Failed to load ground-truth annotations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    previousFocusRef.current = document.activeElement;
    loadList();
    closeBtnRef.current?.focus();
    const onKeyDown = (e) => trapDialogFocusKeyDown(e, dialogRef.current, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose, loadList]);

  if (!isOpen) return null;

  const handleImagePick = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const hash = await computeFileSha256Hex(file);
    setImageHashSha256(hash);
    if (!imageLabel) {
      setImageLabel(file.name.replace(/\.[^/.]+$/, ''));
    }
  };

  const toggleFlag = (listSetter, field) => {
    listSetter((prev) => (prev.includes(field) ? prev.filter((x) => x !== field) : [...prev, field]));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!imageHashSha256.trim() || imageHashSha256.trim().length < 8) {
      setError('Upload an image or enter a SHA-256 hash (min 8 chars).');
      return;
    }
    if (!imageLabel.trim()) {
      setError('Image / commodity label is required.');
      return;
    }

    const dimensions = {};
    if (Number(heightCm) > 0) dimensions.height_cm = Number(heightCm);
    if (packageShape === 'CYLINDRICAL') {
      if (Number(circumferenceCm) > 0) dimensions.circumference_cm = Number(circumferenceCm);
    } else if (Number(widthCm) > 0) {
      dimensions.width_cm = Number(widthCm);
    }
    if (packageShape === 'OTHER' && Number(pdpAreaSqCm) > 0) {
      dimensions.pdpAreaSqCm = Number(pdpAreaSqCm);
    }

    const cleanedDecls = {};
    for (const [k, v] of Object.entries(declarationsMap)) {
      if (String(v || '').trim()) cleanedDecls[k] = String(v).trim();
    }

    const cleanedFonts = {};
    for (const [k, v] of Object.entries(fontHeightsMap)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) cleanedFonts[k] = n;
    }

    setSaving(true);
    try {
      const res = await createAnnotation({
        imageHashSha256: imageHashSha256.trim(),
        imageLabel: imageLabel.trim(),
        datasetSource: datasetSource.trim() || 'REAL_COMMODITY_PHOTO',
        packageShape,
        dimensions,
        panelType,
        declarations: cleanedDecls,
        missingFields,
        unreadableFields,
        measuredFontHeightsMm: Object.keys(cleanedFonts).length > 0 ? cleanedFonts : null,
        prominenceLabels: {
          lowPrintedProminence: lowProminence,
          glareAffected,
          shadowAffected,
        },
        notes: notes.trim() || null,
      });
      if (res.annotation) {
        setAnnotations((prev) => [res.annotation, ...prev]);
        setSuccessMsg(`Saved ground-truth annotation ${res.annotation.id}`);
        setImageLabel('');
        setImageHashSha256('');
        setDeclarationsMap({});
        setMissingFields([]);
        setUnreadableFields([]);
        setFontHeightsMap({});
        setNotes('');
      }
    } catch (err) {
      setError(err.message || 'Failed to save ground-truth annotation.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (annId) => {
    setError(null);
    try {
      await deleteAnnotation(annId);
      setAnnotations((prev) => prev.filter((a) => a.id !== annId));
    } catch (err) {
      setError(err.message || 'Failed to delete annotation.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Real-World Ground-Truth Annotator"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-700 text-white flex items-center justify-center">
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Real-World Ground-Truth Annotator
              </h2>
              <p className="text-[11px] text-slate-500">
                Create verified GroundTruthAnnotation records for REAL_WORLD benchmark evaluation
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close ground-truth annotator modal"
            className="text-slate-500 hover:text-slate-800 p-1.5 rounded-lg hover:bg-slate-200/60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <XCircle className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          {/* Annotation Form */}
          <form onSubmit={handleSave} className="lg:col-span-7 space-y-3">
            {error && (
              <div role="alert" className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            {successMsg && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="gt-file-input" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Hash Real Commodity Image (SHA-256)
                </label>
                <input
                  id="gt-file-input"
                  type="file"
                  accept="image/*"
                  onChange={handleImagePick}
                  className="w-full text-[11px] border border-slate-300 rounded-md p-1.5 bg-slate-50"
                />
              </div>
              <div>
                <label htmlFor="gt-sha256" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Image SHA-256 Hash *
                </label>
                <input
                  id="gt-sha256"
                  type="text"
                  value={imageHashSha256}
                  onChange={(e) => setImageHashSha256(e.target.value)}
                  placeholder="Auto-computed or paste SHA-256"
                  className="w-full text-xs font-mono border border-slate-300 rounded-md px-2.5 py-1.5"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label htmlFor="gt-label" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Commodity / Sample Label *
                </label>
                <input
                  id="gt-label"
                  type="text"
                  value={imageLabel}
                  onChange={(e) => setImageLabel(e.target.value)}
                  placeholder="e.g. Britannia Marie Gold 250g Front"
                  className="w-full text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="gt-source" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Dataset Source
                </label>
                <input
                  id="gt-source"
                  type="text"
                  value={datasetSource}
                  onChange={(e) => setDatasetSource(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label htmlFor="gt-shape" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Shape
                </label>
                <select
                  id="gt-shape"
                  value={packageShape}
                  onChange={(e) => setPackageShape(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-md px-2 py-1.5 bg-white"
                >
                  <option value="RECTANGULAR">RECTANGULAR</option>
                  <option value="CYLINDRICAL">CYLINDRICAL</option>
                  <option value="OTHER">OTHER</option>
                </select>
              </div>
              <div>
                <label htmlFor="gt-panel" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Panel
                </label>
                <select
                  id="gt-panel"
                  value={panelType}
                  onChange={(e) => setPanelType(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-md px-2 py-1.5 bg-white"
                >
                  {['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM'].map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="gt-height" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Height (cm)
                </label>
                <input
                  id="gt-height"
                  type="number"
                  step="0.1"
                  min="0"
                  value={heightCm}
                  onChange={(e) => setHeightCm(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-md px-2 py-1.5"
                />
              </div>
              {packageShape === 'CYLINDRICAL' ? (
                <div>
                  <label htmlFor="gt-circ" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Circumf. (cm)
                  </label>
                  <input
                    id="gt-circ"
                    type="number"
                    step="0.1"
                    min="0"
                    value={circumferenceCm}
                    onChange={(e) => setCircumferenceCm(e.target.value)}
                    className="w-full text-xs border border-slate-300 rounded-md px-2 py-1.5"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="gt-width" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Width (cm)
                  </label>
                  <input
                    id="gt-width"
                    type="number"
                    step="0.1"
                    min="0"
                    value={widthCm}
                    onChange={(e) => setWidthCm(e.target.value)}
                    className="w-full text-xs border border-slate-300 rounded-md px-2 py-1.5"
                  />
                </div>
              )}
            </div>

            {packageShape === 'OTHER' && (
              <div>
                <label htmlFor="gt-pdp-explicit" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Optional Explicit PDP Area (cm²)
                </label>
                <input
                  id="gt-pdp-explicit"
                  type="number"
                  step="0.1"
                  min="0"
                  value={pdpAreaSqCm}
                  onChange={(e) => setPdpAreaSqCm(e.target.value)}
                  placeholder="Leave blank if irregular geometry cannot be measured"
                  className="w-full text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
                />
              </div>
            )}

            {/* Statutory Fields Ground Truth Matrix */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 font-bold text-[11px] text-slate-700">
                Ground-Truth Declarations, Font Heights (mm) &amp; Negative Labels
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                {STATUTORY_DECLARATION_FIELDS.map((field) => (
                  <div key={field} className="p-2 grid grid-cols-12 items-center gap-1.5 text-[11px]">
                    <label htmlFor={`gt-decl-${field}`} className="col-span-3 font-semibold text-slate-700 truncate">
                      {DECLARATION_LABELS[field] || field}
                    </label>
                    <input
                      id={`gt-decl-${field}`}
                      type="text"
                      placeholder="Printed text value"
                      value={declarationsMap[field] || ''}
                      onChange={(e) =>
                        setDeclarationsMap((prev) => ({ ...prev, [field]: e.target.value }))
                      }
                      className="col-span-4 border border-slate-200 rounded px-2 py-1 text-[11px]"
                    />
                    <input
                      aria-label={`${field} font height mm`}
                      type="number"
                      step="0.05"
                      min="0"
                      placeholder="mm"
                      value={fontHeightsMap[field] || ''}
                      onChange={(e) =>
                        setFontHeightsMap((prev) => ({ ...prev, [field]: e.target.value }))
                      }
                      className="col-span-2 border border-slate-200 rounded px-1.5 py-1 text-[11px] font-mono"
                    />
                    <label className="col-span-1 flex items-center justify-center gap-1 cursor-pointer" title="Truly missing">
                      <input
                        type="checkbox"
                        checked={missingFields.includes(field)}
                        onChange={() => toggleFlag(setMissingFields, field)}
                      />
                      <span className="text-[10px]">Miss</span>
                    </label>
                    <label className="col-span-2 flex items-center justify-center gap-1 cursor-pointer" title="Unreadable">
                      <input
                        type="checkbox"
                        checked={unreadableFields.includes(field)}
                        onChange={() => toggleFlag(setUnreadableFields, field)}
                      />
                      <span className="text-[10px]">Unread</span>
                    </label>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lowProminence}
                  onChange={(e) => setLowProminence(e.target.checked)}
                />
                Low Printed Prominence
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={glareAffected}
                  onChange={(e) => setGlareAffected(e.target.checked)}
                />
                Glare Affected
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shadowAffected}
                  onChange={(e) => setShadowAffected(e.target.checked)}
                />
                Shadow Affected
              </label>
            </div>

            <div>
              <label htmlFor="gt-notes" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Inspector / Caliper Notes
              </label>
              <input
                id="gt-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional physical measurement & lighting notes"
                className="w-full text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
            >
              {saving ? 'Saving Annotation...' : 'Save Ground-Truth Annotation'}
            </button>
          </form>

          {/* Stored Annotations List */}
          <div className="lg:col-span-5 flex flex-col gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Saved Real-World Records ({annotations.length})
            </h3>
            <div className="border border-slate-200 rounded-xl bg-slate-50 p-2.5 space-y-2 max-h-[520px] overflow-y-auto">
              {loading && <p className="text-slate-500 text-center py-4">Loading annotations...</p>}
              {!loading && annotations.length === 0 && (
                <p className="text-slate-500 text-center py-6">
                  No GroundTruthAnnotation records saved yet.
                </p>
              )}
              {annotations.map((ann) => (
                <div
                  key={ann.id}
                  className="bg-white rounded-lg border border-slate-200 p-2.5 space-y-1"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{ann.imageLabel}</div>
                      <div className="text-[10px] font-mono text-slate-500 truncate">
                        {ann.id} · {ann.packageShape} · {ann.panelType}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(ann.id)}
                      aria-label={`Delete annotation ${ann.imageLabel}`}
                      className="text-[10px] font-semibold text-rose-700 hover:text-rose-900 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-2 py-0.5 rounded cursor-pointer shrink-0"
                    >
                      Delete
                    </button>
                  </div>
                  <div className="text-[10px] font-mono text-slate-600 truncate">
                    SHA-256: {ann.imageHashSha256}
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                      Decls: {Object.keys(ann.declarations || {}).length}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200">
                      Missing: {(ann.missingFields || []).length}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                      Unreadable: {(ann.unreadableFields || []).length}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
