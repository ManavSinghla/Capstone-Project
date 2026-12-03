import React, { useState, useEffect, useCallback, useRef } from 'react';
import Navbar from './components/Navbar';
import ImageUploader from './components/ImageUploader';
import BoundingBoxCanvas from './components/BoundingBoxCanvas';
import HITLDeclarationEditor from './components/HITLDeclarationEditor';
import ComplianceScorecard from './components/ComplianceScorecard';
import QualityBanner from './components/QualityBanner';
import SlackFillCard from './components/SlackFillCard';
import PenaltyNoticeModal from './components/PenaltyNoticeModal';
import MLInsightsCard from './components/MLInsightsCard';
import MLBenchmarkModal from './components/MLBenchmarkModal';
import FontCalibrationCard from './components/FontCalibrationCard';
import MultiPanelCoverageCard from './components/MultiPanelCoverageCard';
import PoseCameraModal from './components/PoseCameraModal';
import { PRESETS, calculateClientPdpArea } from './services/clientComplianceEngine';
import {
  evaluatePreset,
  liveReEvaluate,
  processInspection,
  retryInspectionOcr,
  generatePdfReport,
  warmupOcrService,
} from './services/api';

function validateDimensionsClient(shape, dims = {}) {
  const s = String(shape || 'RECTANGULAR').toUpperCase();
  const h = Number(dims?.height_cm);
  if (!Number.isFinite(h) || h <= 0) return 'Enter a positive Height (cm).';
  if (s === 'CYLINDRICAL') {
    const c = Number(dims?.circumference_cm);
    if (!Number.isFinite(c) || c <= 0) return 'Enter a positive Circumference (cm).';
  } else {
    const w = Number(dims?.width_cm);
    if (!Number.isFinite(w) || w <= 0) return 'Enter a positive Width (cm).';
  }
  return null;
}

export default function App() {
  // Inspection Identity & Mode State
  const [activePresetId, setActivePresetId] = useState('preset-compliant-biscuit');
  const [activeInspectionId, setActiveInspectionId] = useState(null);
  const [dataSource, setDataSource] = useState('DEMO_PRESET'); // DEMO_PRESET | REAL_OCR | MOCK_OCR | MANUAL | IDLE
  const [imageUrl, setImageUrl] = useState(PRESETS[0].imageUrl);
  const [imageDimensions, setImageDimensions] = useState({ width: 600, height: 600 });
  const [productName, setProductName] = useState(PRESETS[0].productName);
  const [brandName, setBrandName] = useState(PRESETS[0].brandName);
  const [packageShape, setPackageShape] = useState(PRESETS[0].packageShape);
  const [dimensions, setDimensions] = useState(PRESETS[0].dimensions);
  const [quality, setQuality] = useState(PRESETS[0].quality);
  const [textBlocks, setTextBlocks] = useState(PRESETS[0].textBlocks);

  // Declarations & Compliance State (Authoritative Backend Only)
  const [declarations, setDeclarations] = useState({});
  const [originalAiDeclarations, setOriginalAiDeclarations] = useState({});
  const [evaluations, setEvaluations] = useState([]);
  const [overallStatus, setOverallStatus] = useState('IDLE');
  const [slackFill, setSlackFill] = useState(null);
  const [penaltyInfo, setPenaltyInfo] = useState(null);
  const [mlAnalysis, setMlAnalysis] = useState(null);
  const [fontCalibration, setFontCalibration] = useState(null);
  const [multiPanelSummary, setMultiPanelSummary] = useState(null);
  const [uploadedImages, setUploadedImages] = useState([]);
  const [panelPreviewUrls, setPanelPreviewUrls] = useState([]);
  const [activePanelIndex, setActivePanelIndex] = useState(0);
  const [selectedPanelType, setSelectedPanelType] = useState('AUTO');
  const [isPenaltyModalOpen, setIsPenaltyModalOpen] = useState(false);
  const [isMlModalOpen, setIsMlModalOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  // UI & Error State
  const [selectedBlockId, setSelectedBlockId] = useState(null);
  const [selectedFieldKey, setSelectedFieldKey] = useState(null);
  const [hoveredFieldKey, setHoveredFieldKey] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [ocrError, setOcrError] = useState(null);
  const [backendError, setBackendError] = useState(null);
  const [dimensionError, setDimensionError] = useState(null);

  const objectUrlRef = useRef(null);
  const previewUrlsRef = useRef([]);
  const panelSessionFilesRef = useRef([]);
  const uploaderInputRef = useRef(null);
  const evalSeqRef = useRef(0);
  const debounceTimerRef = useRef(null);

  const revokeAllPreviewUrls = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    for (const u of previewUrlsRef.current) {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    }
    previewUrlsRef.current = [];
  }, []);

  // Cleanup any created object URLs on unmount
  useEffect(() => {
    return () => {
      revokeAllPreviewUrls();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [revokeAllPreviewUrls]);

  const setPreviewObjectUrl = (file) => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;
    setImageUrl(url);
  };

  // Authoritative Backend Re-evaluation Runner (sequence-guarded against stale races)
  const runAuthoritativeEvaluation = useCallback(
    async (updatedDeclarations, updatedShape, updatedDims, activeCalibration = fontCalibration) => {
      const dimErr = validateDimensionsClient(updatedShape, updatedDims);
      setDimensionError(dimErr);
      if (dimErr) {
        return;
      }

      const seq = ++evalSeqRef.current;
      const pdpArea = calculateClientPdpArea(updatedShape, updatedDims);
      setIsEvaluating(true);
      setBackendError(null);

      try {
        const minObservedFontHeightMm = activeCalibration?.is_calibrated
          ? activeCalibration.min_statutory_font_mm
          : null;
        const res = await liveReEvaluate({
          declarations: updatedDeclarations,
          packageShape: updatedShape,
          dimensions: updatedDims,
          pdpAreaSqCm: pdpArea,
          context: {
            minObservedFontHeightMm,
            fontCalibration: activeCalibration || null,
            allPanelsCovered: Boolean(multiPanelSummary?.allPanelsCovered),
            conflictRuleCodes: multiPanelSummary?.conflictRuleCodes || {},
          },
        });
        if (seq !== evalSeqRef.current) return; // Ignore stale response
        setEvaluations(res.evaluations || []);
        setOverallStatus(res.overallStatus || 'NEEDS_REVIEW');
        setSlackFill(res.slackFill || null);
        setPenaltyInfo(res.penaltyInfo || null);
        setOcrError(null);
      } catch (err) {
        if (seq !== evalSeqRef.current) return;
        setEvaluations([]);
        setOverallStatus('EVALUATION_UNAVAILABLE');
        setSlackFill(null);
        setPenaltyInfo(null);
        setBackendError(err.message || 'Unable to reach backend compliance engine.');
      } finally {
        if (seq === evalSeqRef.current) {
          setIsEvaluating(false);
        }
      }
    },
    [fontCalibration, multiPanelSummary]
  );

  const scheduleEvaluation = useCallback(
    (updatedDeclarations, updatedShape, updatedDims, immediate = false) => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (immediate) {
        runAuthoritativeEvaluation(updatedDeclarations, updatedShape, updatedDims);
      } else {
        debounceTimerRef.current = setTimeout(() => {
          runAuthoritativeEvaluation(updatedDeclarations, updatedShape, updatedDims);
        }, 250);
      }
    },
    [runAuthoritativeEvaluation]
  );

  // Load a Demo Preset via Backend Authoritative Evaluation
  const loadDemoPreset = useCallback(async (preset) => {
    const seq = ++evalSeqRef.current;
    setActivePresetId(preset.id);
    setActiveInspectionId(null);
    setDataSource('DEMO_PRESET');
    revokeAllPreviewUrls();
    panelSessionFilesRef.current = [];
    setUploadedImages([]);
    setPanelPreviewUrls([]);
    setActivePanelIndex(0);
    setMultiPanelSummary(null);
    setSelectedPanelType('AUTO');
    setImageUrl(preset.imageUrl);
    setImageDimensions({ width: 600, height: 600 });
    setProductName(preset.productName);
    setBrandName(preset.brandName);
    setPackageShape(preset.packageShape);
    setDimensions(preset.dimensions);
    setQuality(preset.quality);
    setTextBlocks(preset.textBlocks);
    setOcrError(null);
    setBackendError(null);
    setDimensionError(null);
    setSelectedBlockId(null);
    setSelectedFieldKey(null);
    setIsEvaluating(true);

    try {
      const res = await evaluatePreset(preset.id);
      if (seq !== evalSeqRef.current) return;
      setActiveInspectionId(res.inspectionId || null);
      setDeclarations(res.declarations || {});
      setOriginalAiDeclarations(JSON.parse(JSON.stringify(res.declarations || {})));
      setEvaluations(res.evaluations || []);
      setOverallStatus(res.overallStatus || 'NEEDS_REVIEW');
      setSlackFill(res.slackFill || null);
      setPenaltyInfo(res.penaltyInfo || null);
      setMlAnalysis(res.mlAnalysis || null);
      setFontCalibration(res.fontCalibration || null);
    } catch (err) {
      if (seq !== evalSeqRef.current) return;
      setDeclarations({});
      setOriginalAiDeclarations({});
      setEvaluations([]);
      setOverallStatus('EVALUATION_UNAVAILABLE');
      setSlackFill(null);
      setPenaltyInfo(null);
      setBackendError(err.message || 'Backend unavailable for demo preset evaluation.');
    } finally {
      if (seq === evalSeqRef.current) {
        setIsEvaluating(false);
      }
    }
  }, [revokeAllPreviewUrls]);

  // Load initial demo preset on mount and pre-warm OCR container
  useEffect(() => {
    loadDemoPreset(PRESETS[0]);
    warmupOcrService();
  }, [loadDemoPreset]);

  // Clear state cleanly when switching to Real Inspection mode
  const resetToCustomInspection = () => {
    evalSeqRef.current += 1;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    revokeAllPreviewUrls();
    setActivePresetId('');
    setActiveInspectionId(null);
    setDataSource('IDLE');
    panelSessionFilesRef.current = [];
    setUploadedImages([]);
    setPanelPreviewUrls([]);
    setActivePanelIndex(0);
    setMultiPanelSummary(null);
    setSelectedPanelType('AUTO');
    setImageUrl(null);
    setImageDimensions(null);
    setProductName('Custom Product Inspection');
    setBrandName('');
    setPackageShape('RECTANGULAR');
    setDimensions({ height_cm: 15, width_cm: 10, depth_cm: 5 });
    setQuality(null);
    setTextBlocks([]);
    setDeclarations({});
    setOriginalAiDeclarations({});
    setEvaluations([]);
    setOverallStatus('IDLE');
    setSlackFill(null);
    setPenaltyInfo(null);
    setMlAnalysis(null);
    setFontCalibration(null);
    setIsPenaltyModalOpen(false);
    setOcrError(null);
    setBackendError(null);
    setDimensionError(null);
    setSelectedBlockId(null);
    setSelectedFieldKey(null);
  };

  // Preset Selection handler
  const handleSelectPreset = (presetId) => {
    if (!presetId) {
      resetToCustomInspection();
      return;
    }
    const preset = PRESETS.find((p) => p.id === presetId);
    if (preset) loadDemoPreset(preset);
  };

  // Inspector modifies a declaration field (Human-in-the-loop)
  const handleFieldChange = (fieldKey, updatedNormalizedValue) => {
    const current = declarations[fieldKey] || {
      rawText: 'Inspector Manual Entry',
      confidence: 1.0,
      boundingBox: null,
    };

    const updated = {
      ...declarations,
      [fieldKey]: {
        ...current,
        isUserOverridden: true,
        normalizedValue: updatedNormalizedValue,
      },
    };

    setDeclarations(updated);
    if (dataSource === 'IDLE' || ocrError) setDataSource('MANUAL');
    scheduleEvaluation(updated, packageShape, dimensions, false);
  };

  // Reset a field back to original OCR extraction (or clear if manually added)
  const handleResetField = (fieldKey) => {
    const updated = { ...declarations };
    if (originalAiDeclarations[fieldKey]) {
      updated[fieldKey] = JSON.parse(JSON.stringify(originalAiDeclarations[fieldKey]));
    } else {
      delete updated[fieldKey];
    }
    setDeclarations(updated);
    scheduleEvaluation(updated, packageShape, dimensions, true);
  };

  // Dimensions Change handler with live authoritative re-evaluation
  const handleDimensionsChange = (newDims) => {
    setDimensions(newDims);
    const dimErr = validateDimensionsClient(packageShape, newDims);
    setDimensionError(dimErr);
    if (!dimErr && (Object.keys(declarations).length > 0 || evaluations.length > 0)) {
      scheduleEvaluation(declarations, packageShape, newDims, false);
    }
  };

  // Package Shape Change handler
  const handlePackageShapeChange = (newShape) => {
    setPackageShape(newShape);
    const updatedDims =
      newShape === 'CYLINDRICAL' && !dimensions.circumference_cm
        ? { height_cm: dimensions.height_cm || 15, circumference_cm: 20 }
        : newShape === 'RECTANGULAR' && !dimensions.width_cm
        ? { height_cm: dimensions.height_cm || 15, width_cm: 10, depth_cm: dimensions.depth_cm || 5 }
        : dimensions;
    setDimensions(updatedDims);
    const dimErr = validateDimensionsClient(newShape, updatedDims);
    setDimensionError(dimErr);
    if (!dimErr && (Object.keys(declarations).length > 0 || evaluations.length > 0)) {
      scheduleEvaluation(declarations, newShape, updatedDims, true);
    }
  };

  // Apply OCR Inspection Result safely
  const applyOcrSuccessResult = (result, nextPreviewUrls = null) => {
    setActiveInspectionId(result.inspectionId || null);
    setDataSource(result.isMockOcr ? 'MOCK_OCR' : 'REAL_OCR');
    setTextBlocks(result.textBlocks || []);
    setDeclarations(result.declarations || {});
    setOriginalAiDeclarations(JSON.parse(JSON.stringify(result.declarations || {})));
    setEvaluations(result.evaluations || []);
    setOverallStatus(result.overallStatus || 'NEEDS_REVIEW');
    setSlackFill(result.slackFill || null);
    setPenaltyInfo(result.penaltyInfo || null);
    setMlAnalysis(result.mlAnalysis || null);
    setFontCalibration(result.fontCalibration || null);
    setMultiPanelSummary(result.multiPanelSummary || null);
    setUploadedImages(result.images || []);
    if (Array.isArray(nextPreviewUrls) && nextPreviewUrls.length > 0) {
      setActivePanelIndex(nextPreviewUrls.length - 1);
    }
    const nextSuggested = result.multiPanelSummary?.captureGuidance?.recommended_next_panel;
    if (nextSuggested && selectedPanelType !== 'AUTO') {
      setSelectedPanelType(nextSuggested);
    }
    setQuality(result.quality || null);
    setImageDimensions(result.imageDimensions || null);
    setOcrError(null);
    setBackendError(null);
  };

  // Custom User Image Upload Handler (supports single panel, multi-panel batch, & sequential session append)
  const handleImageSelected = async (filesOrFile, panelTypeOverride) => {
    if (isProcessing) return;
    const files = (Array.isArray(filesOrFile) ? filesOrFile : [filesOrFile]).filter(Boolean);
    if (files.length === 0) return;

    const dimErr = validateDimensionsClient(packageShape, dimensions);
    setDimensionError(dimErr);
    if (dimErr) return;

    const isAppendingLive = Boolean(activeInspectionId && dataSource !== 'DEMO_PRESET');
    const chosenPanel = panelTypeOverride || selectedPanelType || 'PDP';
    const newUrls = files.map((f) => URL.createObjectURL(f));
    const multiPanels = ['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM'];
    const remainingPanels = multiPanels.filter((p) => p !== chosenPanel);
    const assignedPanels =
      files.length === 1
        ? [chosenPanel]
        : chosenPanel === 'AUTO'
        ? files.map(() => 'AUTO')
        : files.map((_, idx) => (idx === 0 ? chosenPanel : remainingPanels[idx - 1] || 'BACK'));

    const previousEntries = isAppendingLive ? [...panelSessionFilesRef.current] : [];
    const newEntries = files.map((f, idx) => ({ file: f, panelType: assignedPanels[idx] || 'AUTO' }));
    panelSessionFilesRef.current = [...previousEntries, ...newEntries];

    let nextPreviewUrls;
    if (isAppendingLive) {
      previewUrlsRef.current = [...previewUrlsRef.current, ...newUrls];
      nextPreviewUrls = [...panelPreviewUrls, ...newUrls];
      setPanelPreviewUrls(nextPreviewUrls);
      setImageUrl(newUrls[newUrls.length - 1]);
      setActivePanelIndex(nextPreviewUrls.length - 1);
    } else {
      revokeAllPreviewUrls();
      previewUrlsRef.current = [...newUrls];
      nextPreviewUrls = [...newUrls];
      setPanelPreviewUrls(nextPreviewUrls);
      setUploadedImages([]);
      setMultiPanelSummary(null);
      setActivePanelIndex(0);
      setActiveInspectionId(null);
      setImageUrl(newUrls[0]);
      setImageDimensions(null);
      const derivedName = files[0].name.replace(/\.[^/.]+$/, '') || 'Uploaded Product Label';
      setProductName(derivedName);
      setBrandName('');
      setQuality(null);
      setTextBlocks([]);
      setDeclarations({});
      setOriginalAiDeclarations({});
      setEvaluations([]);
      setOverallStatus('IDLE');
      setSlackFill(null);
      setPenaltyInfo(null);
      setMlAnalysis(null);
      setFontCalibration(null);
      setIsPenaltyModalOpen(false);
    }

    evalSeqRef.current += 1;
    setIsProcessing(true);
    setActivePresetId('');
    setDataSource('REAL_OCR');
    setOcrError(null);
    setBackendError(null);

    const buildFormData = (entries, reuseInspectionId = null) => {
      const fd = new FormData();
      if (entries.length === 1) {
        fd.append('image', entries[0].file);
        fd.append('panelType', entries[0].panelType);
      } else {
        entries.forEach((e) => fd.append('images', e.file));
        fd.append('panelTypes', JSON.stringify(entries.map((e) => e.panelType)));
      }
      if (reuseInspectionId) {
        fd.append('existingInspectionId', reuseInspectionId);
      }
      fd.append('packageShape', packageShape);
      fd.append('dimensions', JSON.stringify(dimensions));
      if (!reuseInspectionId && entries[0]?.file) {
        fd.append('productName', entries[0].file.name.replace(/\.[^/.]+$/, '') || 'Uploaded Product Label');
      }
      return fd;
    };

    try {
      let result = await processInspection(
        buildFormData(newEntries, isAppendingLive ? activeInspectionId : null)
      );

      // Self-heal if Render restarted/redeployed and dropped previous in-memory panels
      const expectedTotal = panelSessionFilesRef.current.length;
      if (isAppendingLive && previousEntries.length > 0 && (result.images?.length || 0) < expectedTotal) {
        result = await processInspection(buildFormData(panelSessionFilesRef.current, null));
      }

      if (Array.isArray(result.images) && result.images.length === panelSessionFilesRef.current.length) {
        panelSessionFilesRef.current = panelSessionFilesRef.current.map((entry, idx) => ({
          ...entry,
          panelType: result.images[idx]?.panelType || entry.panelType,
        }));
      }
      applyOcrSuccessResult(result, nextPreviewUrls);
    } catch (err) {
      if (err.status === 404 && panelSessionFilesRef.current.length > 0) {
        try {
          const recovered = await processInspection(buildFormData(panelSessionFilesRef.current, null));
          applyOcrSuccessResult(recovered, nextPreviewUrls);
          return;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      if (err.code === 'OCR_FAILED' && err.data?.inspectionId) {
        setActiveInspectionId(err.data.inspectionId);
        setOverallStatus('OCR_FAILED');
        setOcrError(err.message);
      } else if (err.code === 'NETWORK' || err.code === 'TIMEOUT' || err.code === 'CONFIG') {
        setOverallStatus('BACKEND_UNAVAILABLE');
        setBackendError(err.message);
      } else {
        setOverallStatus('OCR_FAILED');
        setOcrError(err.message || 'Image inspection failed.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  // Retry OCR on already-uploaded inspection without re-uploading (or rehydrate cleanly on 404)
  const handleRetryOcr = async () => {
    if (!activeInspectionId || isProcessing) return;
    setIsProcessing(true);
    setOcrError(null);
    setBackendError(null);
    try {
      const res = await retryInspectionOcr(activeInspectionId);
      if (res.inspection) {
        applyOcrSuccessResult(res.inspection);
      }
    } catch (err) {
      if (err.status === 404 && panelSessionFilesRef.current.length > 0) {
        try {
          const entries = panelSessionFilesRef.current;
          const fd = new FormData();
          if (entries.length === 1) {
            fd.append('image', entries[0].file);
            fd.append('panelType', entries[0].panelType);
          } else {
            entries.forEach((e) => fd.append('images', e.file));
            fd.append('panelTypes', JSON.stringify(entries.map((e) => e.panelType)));
          }
          fd.append('packageShape', packageShape);
          fd.append('dimensions', JSON.stringify(dimensions));
          fd.append('productName', productName || 'Uploaded Product Label');
          const recovered = await processInspection(fd);
          applyOcrSuccessResult(recovered);
          return;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      setOverallStatus('OCR_FAILED');
      setOcrError(err.message || 'Retry OCR failed.');
    } finally {
      setIsProcessing(false);
    }
  };

  // Canvas block click handler
  const handleSelectBlock = (block) => {
    setSelectedBlockId(block.id);
    if (block.fieldKey) {
      setSelectedFieldKey(block.fieldKey);
      return;
    }
    // Match against extracted declaration rawText when fieldKey is omitted (e.g. real OCR)
    const matchedKey = Object.keys(declarations).find(
      (k) => declarations[k]?.rawText && declarations[k].rawText.includes(block.text)
    );
    if (matchedKey) setSelectedFieldKey(matchedKey);
  };

  const canExportPdf =
    !isProcessing &&
    !isEvaluating &&
    !backendError &&
    !dimensionError &&
    evaluations.length > 0 &&
    overallStatus !== 'OCR_FAILED' &&
    overallStatus !== 'EVALUATION_UNAVAILABLE' &&
    overallStatus !== 'BACKEND_UNAVAILABLE';

  // Official PDF Memo Exporter
  const handleExportPdf = async () => {
    if (!canExportPdf || isExportingPdf) return;
    try {
      setIsExportingPdf(true);
      const pdpArea = calculateClientPdpArea(packageShape, dimensions);
      const blob = await generatePdfReport({
        inspectionId: activeInspectionId || undefined,
        productName: productName || 'Packaged Commodity',
        brandName: brandName || '',
        packageShape,
        dimensions,
        pdpAreaSqCm: pdpArea,
        overallStatus,
        declarations,
        evaluations,
        quality,
        isDemoMode: dataSource === 'DEMO_PRESET',
        isMockOcr: dataSource === 'MOCK_OCR',
        dataSource,
      });

      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const sanitizedName = (productName || 'commodity').toLowerCase().replace(/[^a-z0-9]/g, '-');
      a.download = `compliance-audit-${sanitizedName}-${Date.now()}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      setBackendError(`Failed to generate PDF audit report: ${err.message}`);
    } finally {
      setIsExportingPdf(false);
    }
  };

  const activePreviewUrl = panelPreviewUrls[activePanelIndex] || imageUrl;
  const activeUploadedImage = uploadedImages[activePanelIndex] || null;
  const activeImageDimensions = activeUploadedImage?.imageDimensions || imageDimensions;
  const visibleTextBlocks =
    uploadedImages.length > 1 && activeUploadedImage
      ? textBlocks.filter(
          (b) => b.image_id === activeUploadedImage.id || b.panel_type === activeUploadedImage.panelType
        )
      : textBlocks;

  const handleRequestCapturePanel = (panelType, triggerBrowse = true) => {
    setSelectedPanelType(panelType);
    if (triggerBrowse && !isProcessing) {
      uploaderInputRef.current?.click();
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans antialiased text-slate-900">
      <Navbar
        overallStatus={overallStatus}
        dataSource={dataSource}
        presets={PRESETS}
        activePresetId={activePresetId}
        onSelectPreset={handleSelectPreset}
        isProcessing={isProcessing}
        isEvaluating={isEvaluating}
        onExportPdf={handleExportPdf}
        isExportingPdf={isExportingPdf}
        canExportPdf={canExportPdf}
        onOpenMlModal={() => setIsMlModalOpen(true)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-5 flex flex-col gap-4 sm:gap-5">
        <QualityBanner quality={quality} isDemoMode={dataSource === 'DEMO_PRESET'} />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 flex-1 items-start">
          {/* Left Column: Image & Canvas */}
          <div className="lg:col-span-6 flex flex-col gap-4 min-w-0">
            <ImageUploader
              onImageSelected={handleImageSelected}
              dimensions={dimensions}
              onDimensionsChange={handleDimensionsChange}
              packageShape={packageShape}
              onPackageShapeChange={handlePackageShapeChange}
              isProcessing={isProcessing}
              dimensionError={dimensionError}
              selectedPanelType={selectedPanelType}
              onPanelTypeChange={setSelectedPanelType}
              capturedPanels={multiPanelSummary?.coveredPanels || []}
              recommendedPanel={multiPanelSummary?.captureGuidance?.recommended_next_panel || null}
              hasActiveSession={Boolean(activeInspectionId && dataSource !== 'DEMO_PRESET')}
              onResetSession={resetToCustomInspection}
              onOpenCamera={() => setIsCameraOpen(true)}
              fileInputRef={uploaderInputRef}
            />

            {multiPanelSummary && (
              <MultiPanelCoverageCard
                multiPanelSummary={multiPanelSummary}
                uploadedImages={uploadedImages}
                activePanelIndex={activePanelIndex}
                onSelectPanelIndex={setActivePanelIndex}
                onRequestCapturePanel={handleRequestCapturePanel}
                onOpenCameraForPanel={(pt) => {
                  setSelectedPanelType(pt);
                  setIsCameraOpen(true);
                }}
                isProcessing={isProcessing}
              />
            )}

            <BoundingBoxCanvas
              imageUrl={activePreviewUrl}
              imageDimensions={activeImageDimensions}
              textBlocks={visibleTextBlocks}
              selectedBlockId={selectedBlockId}
              onSelectBlock={handleSelectBlock}
              hoveredFieldKey={hoveredFieldKey}
              isProcessing={isProcessing}
              ocrError={ocrError}
            />
          </div>

          {/* Right Column: HITL Editor, Slack-Fill & Compliance Scorecard */}
          <div className="lg:col-span-6 flex flex-col gap-4 min-w-0">
            <HITLDeclarationEditor
              declarations={declarations}
              onFieldChange={handleFieldChange}
              onResetField={handleResetField}
              onFieldHover={setHoveredFieldKey}
              selectedFieldKey={selectedFieldKey}
              isEvaluating={isEvaluating}
            />

            {slackFill && <SlackFillCard slackFill={slackFill} />}

            {fontCalibration && (
              <FontCalibrationCard
                fontCalibration={fontCalibration}
                rule7Evaluation={evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE') || null}
              />
            )}

            {mlAnalysis && (
              <MLInsightsCard
                mlAnalysis={mlAnalysis}
                onOpenBenchmarks={() => setIsMlModalOpen(true)}
              />
            )}

            <ComplianceScorecard
              evaluations={evaluations}
              overallStatus={overallStatus}
              dataSource={dataSource}
              ocrError={ocrError}
              backendError={backendError}
              isEvaluating={isEvaluating}
              canRetryOcr={Boolean(activeInspectionId)}
              onRetryOcr={handleRetryOcr}
              onRetryEvaluation={() => runAuthoritativeEvaluation(declarations, packageShape, dimensions)}
              onStartManualEntry={() => {
                setDataSource('MANUAL');
                setOcrError(null);
                runAuthoritativeEvaluation(declarations, packageShape, dimensions);
              }}
              onExportPdf={handleExportPdf}
              isExportingPdf={isExportingPdf}
              canExportPdf={canExportPdf}
              penaltyInfo={penaltyInfo}
              onOpenPenaltyModal={() => setIsPenaltyModalOpen(true)}
            />
          </div>
        </div>
      </main>

      <PenaltyNoticeModal
        isOpen={isPenaltyModalOpen}
        onClose={() => setIsPenaltyModalOpen(false)}
        penaltyInfo={penaltyInfo}
        productName={productName}
        inspectionId={activeInspectionId || 'LIVE-INSP'}
      />

      <MLBenchmarkModal
        isOpen={isMlModalOpen}
        onClose={() => setIsMlModalOpen(false)}
      />

      <PoseCameraModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        selectedPanelType={selectedPanelType}
        onPanelTypeChange={setSelectedPanelType}
        capturedPanels={multiPanelSummary?.coveredPanels || []}
        packageShape={packageShape}
        isProcessing={isProcessing}
        multiPanelSummary={multiPanelSummary}
        onCaptureImage={handleImageSelected}
      />

      <footer className="bg-white border-t border-slate-200 py-3.5 px-4 sm:px-6 text-center text-[11px] sm:text-xs text-slate-500">
        Legal Metrology (Packaged Commodities) Compliance Checker · Smart India Hackathon Problem Statement 26034 · Department of Consumer Affairs
      </footer>
    </div>
  );
}
