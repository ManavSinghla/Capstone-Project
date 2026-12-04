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
import InspectionSessionHud from './components/InspectionSessionHud';
import DetectabilityHeatmapCard from './components/DetectabilityHeatmapCard';
import MeasurementUncertaintyCard from './components/MeasurementUncertaintyCard';
import ProminenceRiskCard from './components/ProminenceRiskCard';
import ResearchBenchmarkModal from './components/ResearchBenchmarkModal';
import GroundTruthAnnotatorModal from './components/GroundTruthAnnotatorModal';
import {
  PRESETS,
  calculateClientPdpArea,
  validateDimensionsClient,
} from './services/clientComplianceEngine';
import {
  evaluatePreset,
  liveReEvaluate,
  processInspection,
  appendCaptureToInspection,
  completeInspectionSession,
  patchDeclarationOverride,
  retryInspectionOcr,
  generatePdfReport,
  warmupOcrService,
} from './services/api';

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

  // 15-Step Stateful Research Pipeline State
  const [sessionStatus, setSessionStatus] = useState('INSPECTION_IN_PROGRESS');
  const [captureBudget, setCaptureBudget] = useState(6);
  const [capturesUsed, setCapturesUsed] = useState(0);
  const [pipelineStep, setPipelineStep] = useState(0);
  const [terminationReason, setTerminationReason] = useState('');
  const [unresolvedDeclarations, setUnresolvedDeclarations] = useState([]);
  const [detectabilitySummary, setDetectabilitySummary] = useState(null);
  const [measurementIntervals, setMeasurementIntervals] = useState([]);
  const [negativeEvidence, setNegativeEvidence] = useState(null);
  const [evidenceCorrelationGroups, setEvidenceCorrelationGroups] = useState([]);
  const [captureRecommendations, setCaptureRecommendations] = useState([]);
  const [localCalibrations, setLocalCalibrations] = useState([]);
  const [prominenceAnalysis, setProminenceAnalysis] = useState(null);

  // Modals State
  const [isPenaltyModalOpen, setIsPenaltyModalOpen] = useState(false);
  const [isMlModalOpen, setIsMlModalOpen] = useState(false);
  const [isResearchBenchmarkOpen, setIsResearchBenchmarkOpen] = useState(false);
  const [isAnnotatorOpen, setIsAnnotatorOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  // UI & Error State
  const [selectedBlockId, setSelectedBlockId] = useState(null);
  const [selectedFieldKey, setSelectedFieldKey] = useState(null);
  const [hoveredFieldKey, setHoveredFieldKey] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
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
      try {
        URL.revokeObjectURL(u);
      } catch {
        /* ignore */
      }
    }
    previewUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      revokeAllPreviewUrls();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [revokeAllPreviewUrls]);

  const clearResearchTelemetry = useCallback(() => {
    setSessionStatus('INSPECTION_IN_PROGRESS');
    setCapturesUsed(0);
    setPipelineStep(0);
    setTerminationReason('');
    setUnresolvedDeclarations([]);
    setDetectabilitySummary(null);
    setMeasurementIntervals([]);
    setNegativeEvidence(null);
    setEvidenceCorrelationGroups([]);
    setCaptureRecommendations([]);
    setLocalCalibrations([]);
    setProminenceAnalysis(null);
  }, []);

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
        const hasSpatial = Boolean(detectabilitySummary || negativeEvidence);
        const res = await liveReEvaluate({
          inspectionId: activeInspectionId || undefined,
          productName,
          brandName,
          declarations: updatedDeclarations,
          packageShape: updatedShape,
          dimensions: updatedDims,
          pdpAreaSqCm: pdpArea,
          context: {
            minObservedFontHeightMm,
            fontCalibration: activeCalibration || null,
            allPanelsCovered: Boolean(multiPanelSummary?.allPanelsCovered),
            conflictRuleCodes: multiPanelSummary?.conflictRuleCodes || {},
            measurementIntervals: measurementIntervals.length > 0 ? measurementIntervals : undefined,
            detectabilitySummary: detectabilitySummary || undefined,
            negativeEvidence: detectabilitySummary ? undefined : negativeEvidence || undefined,
            enableNegativeEvidenceGate: hasSpatial,
          },
        });
        if (seq !== evalSeqRef.current) return;
        setEvaluations(res.evaluations || []);
        setOverallStatus(res.overallStatus || 'NEEDS_REVIEW');
        setSlackFill(res.slackFill || null);
        setPenaltyInfo(res.penaltyInfo || null);
        if (res.negativeEvidence) setNegativeEvidence(res.negativeEvidence);
        if (res.detectabilitySummary) setDetectabilitySummary(res.detectabilitySummary);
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
    [
      fontCalibration,
      multiPanelSummary,
      detectabilitySummary,
      negativeEvidence,
      measurementIntervals,
      activeInspectionId,
      productName,
      brandName,
    ]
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
  const loadDemoPreset = useCallback(
    async (preset) => {
      const seq = ++evalSeqRef.current;
      setActivePresetId(preset.id);
      setActiveInspectionId(null);
      setDataSource('DEMO_PRESET');
      revokeAllPreviewUrls();
      clearResearchTelemetry();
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
        if (res.negativeEvidence) setNegativeEvidence(res.negativeEvidence);
        if (res.detectabilitySummary) setDetectabilitySummary(res.detectabilitySummary);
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
    },
    [revokeAllPreviewUrls, clearResearchTelemetry]
  );

  useEffect(() => {
    loadDemoPreset(PRESETS[0]);
    warmupOcrService();
  }, [loadDemoPreset]);

  const resetToCustomInspection = () => {
    evalSeqRef.current += 1;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    revokeAllPreviewUrls();
    clearResearchTelemetry();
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

  const handleSelectPreset = (presetId) => {
    if (!presetId) {
      resetToCustomInspection();
      return;
    }
    const preset = PRESETS.find((p) => p.id === presetId);
    if (preset) loadDemoPreset(preset);
  };

  const syncSingleOverrideWithSession = async (fieldKey, normalizedValue, reset = false) => {
    if (!activeInspectionId || dataSource === 'DEMO_PRESET') return false;
    try {
      const res = await patchDeclarationOverride(activeInspectionId, fieldKey, {
        normalizedValue,
        reset,
      });
      if (res.evaluations) setEvaluations(res.evaluations);
      if (res.overallStatus) setOverallStatus(res.overallStatus);
      if (res.negativeEvidence) setNegativeEvidence(res.negativeEvidence);
      if (res.measurementIntervals) setMeasurementIntervals(res.measurementIntervals);
      if (res.captureRecommendations) setCaptureRecommendations(res.captureRecommendations);
      if (res.sessionStatus) setSessionStatus(res.sessionStatus);
      if (res.terminationReason !== undefined) setTerminationReason(res.terminationReason || '');
      return true;
    } catch {
      return false;
    }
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

    if (activeInspectionId && dataSource !== 'DEMO_PRESET') {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(async () => {
        const synced = await syncSingleOverrideWithSession(fieldKey, updatedNormalizedValue, false);
        if (!synced) {
          runAuthoritativeEvaluation(updated, packageShape, dimensions);
        }
      }, 250);
    } else {
      scheduleEvaluation(updated, packageShape, dimensions, false);
    }
  };

  const handleResetField = async (fieldKey) => {
    const updated = { ...declarations };
    if (originalAiDeclarations[fieldKey]) {
      updated[fieldKey] = JSON.parse(JSON.stringify(originalAiDeclarations[fieldKey]));
    } else {
      delete updated[fieldKey];
    }
    setDeclarations(updated);

    if (activeInspectionId && dataSource !== 'DEMO_PRESET' && !originalAiDeclarations[fieldKey]) {
      const synced = await syncSingleOverrideWithSession(fieldKey, null, true);
      if (synced) return;
    }
    scheduleEvaluation(updated, packageShape, dimensions, true);
  };

  const handleDimensionsChange = (newDims) => {
    setDimensions(newDims);
    const dimErr = validateDimensionsClient(packageShape, newDims);
    setDimensionError(dimErr);
    if (!dimErr && (Object.keys(declarations).length > 0 || evaluations.length > 0)) {
      scheduleEvaluation(declarations, packageShape, newDims, false);
    }
  };

  const handlePackageShapeChange = (newShape) => {
    setPackageShape(newShape);
    const updatedDims =
      newShape === 'CYLINDRICAL' && !dimensions.circumference_cm
        ? { height_cm: dimensions.height_cm || 15, circumference_cm: 20 }
        : newShape === 'RECTANGULAR' && !dimensions.width_cm
        ? { height_cm: dimensions.height_cm || 15, width_cm: 10, depth_cm: dimensions.depth_cm || 5 }
        : newShape === 'OTHER'
        ? {
            ...(dimensions.pdpAreaSqCm ? { pdpAreaSqCm: dimensions.pdpAreaSqCm } : {}),
            ...(dimensions.height_cm ? { height_cm: dimensions.height_cm } : {}),
            ...(dimensions.width_cm ? { width_cm: dimensions.width_cm } : {}),
          }
        : dimensions;
    setDimensions(updatedDims);
    const dimErr = validateDimensionsClient(newShape, updatedDims);
    setDimensionError(dimErr);
    if (!dimErr && (Object.keys(declarations).length > 0 || evaluations.length > 0)) {
      scheduleEvaluation(declarations, newShape, updatedDims, true);
    }
  };

  // Apply OCR & 15-Step Inspection Result safely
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

    // 15-step research state
    setSessionStatus(result.sessionStatus || 'INSPECTION_IN_PROGRESS');
    if (result.captureBudget != null) setCaptureBudget(result.captureBudget);
    setCapturesUsed(result.capturesUsed ?? (result.images?.length || 0));
    setPipelineStep(result.pipelineStep ?? 15);
    setTerminationReason(result.terminationReason || '');
    setUnresolvedDeclarations(result.unresolvedDeclarations || []);
    setDetectabilitySummary(result.detectabilitySummary || null);
    setMeasurementIntervals(result.measurementIntervals || []);
    setNegativeEvidence(result.negativeEvidence || null);
    setEvidenceCorrelationGroups(result.evidenceCorrelationGroups || []);
    setCaptureRecommendations(result.captureRecommendations || []);
    setLocalCalibrations(result.localCalibrations || []);
    setProminenceAnalysis(result.prominenceAnalysis || null);

    if (Array.isArray(nextPreviewUrls) && nextPreviewUrls.length > 0) {
      setActivePanelIndex(nextPreviewUrls.length - 1);
    }
    const nextSuggested =
      result.captureRecommendations?.[0]?.targetPanel ||
      result.multiPanelSummary?.captureGuidance?.recommended_next_panel;
    if (nextSuggested && selectedPanelType !== 'AUTO') {
      setSelectedPanelType(nextSuggested);
    }
    setQuality(result.quality || null);
    setImageDimensions(result.imageDimensions || null);
    setOcrError(null);
    setBackendError(null);
  };

  // Custom User Image Upload / Live Camera Handler (Incremental POST /inspections/:id/captures)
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
      clearResearchTelemetry();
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

    const buildFormData = (entries, includeProductMeta = false, reopenIfCompleted = false) => {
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
      fd.append('captureBudget', String(captureBudget));
      if (reopenIfCompleted) {
        fd.append('reopen', 'true');
      }
      if (includeProductMeta && entries[0]?.file) {
        fd.append('productName', entries[0].file.name.replace(/\.[^/.]+$/, '') || 'Uploaded Product Label');
      }
      return fd;
    };

    try {
      let result;
      if (isAppendingLive) {
        const reopenNeeded = sessionStatus === 'INSPECTION_COMPLETED';
        result = await appendCaptureToInspection(
          activeInspectionId,
          buildFormData(newEntries, false, reopenNeeded)
        );
      } else {
        result = await processInspection(buildFormData(newEntries, true, false));
      }

      // Self-heal if server restarted and dropped previous in-memory panels
      const expectedTotal = panelSessionFilesRef.current.length;
      if (isAppendingLive && previousEntries.length > 0 && (result.images?.length || 0) < expectedTotal) {
        result = await processInspection(buildFormData(panelSessionFilesRef.current, true, false));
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
          const recovered = await processInspection(buildFormData(panelSessionFilesRef.current, true, false));
          applyOcrSuccessResult(recovered, nextPreviewUrls);
          return;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      if (err.code === 'OCR_FAILED') {
        // Restore local file ref list on append failure so budget/files stay accurate
        if (isAppendingLive) {
          panelSessionFilesRef.current = previousEntries;
        }
        if (err.data?.inspectionId) {
          setActiveInspectionId(err.data.inspectionId);
        }
        if (err.data?.capturesUsed != null) {
          setCapturesUsed(err.data.capturesUsed);
        }
        if (!isAppendingLive) {
          setOverallStatus('OCR_FAILED');
        }
        setOcrError(err.message);
      } else if (err.code === 'NETWORK' || err.code === 'TIMEOUT' || err.code === 'CONFIG') {
        setOverallStatus('BACKEND_UNAVAILABLE');
        setBackendError(err.message);
      } else {
        if (!isAppendingLive) setOverallStatus('OCR_FAILED');
        setOcrError(err.message || 'Image inspection failed.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCompleteSession = async (forceComplete = false) => {
    if (!activeInspectionId || isCompleting) return;
    setIsCompleting(true);
    setBackendError(null);
    try {
      const res = await completeInspectionSession(activeInspectionId, { forceComplete });
      if (res.inspection) {
        applyOcrSuccessResult(res.inspection);
      } else {
        if (res.sessionStatus) setSessionStatus(res.sessionStatus);
        if (res.terminationReason) setTerminationReason(res.terminationReason);
        if (res.unresolvedDeclarations) setUnresolvedDeclarations(res.unresolvedDeclarations);
      }
    } catch (err) {
      setBackendError(err.message || 'Failed to finalize inspection session.');
    } finally {
      setIsCompleting(false);
    }
  };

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
          fd.append('captureBudget', String(captureBudget));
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

  const handleSelectBlock = (block) => {
    setSelectedBlockId(block.id);
    if (block.fieldKey) {
      setSelectedFieldKey(block.fieldKey);
      return;
    }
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
        sessionStatus,
        terminationReason: terminationReason || null,
        captureBudget,
        capturesUsed,
        detectabilitySummary,
        negativeEvidence,
        measurementIntervals: measurementIntervals.length > 0 ? measurementIntervals : null,
        prominenceAnalysis,
        captureRecommendations: captureRecommendations.length > 0 ? captureRecommendations : null,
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

  const handleOpenCameraForPanel = (panelType) => {
    setSelectedPanelType(panelType);
    setIsCameraOpen(true);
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
        onOpenResearchBenchmarks={() => setIsResearchBenchmarkOpen(true)}
        onOpenAnnotator={() => setIsAnnotatorOpen(true)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-5 flex flex-col gap-4 sm:gap-5">
        <QualityBanner quality={quality} isDemoMode={dataSource === 'DEMO_PRESET'} />

        <InspectionSessionHud
          inspectionId={activeInspectionId}
          sessionStatus={sessionStatus}
          captureBudget={captureBudget}
          capturesUsed={capturesUsed}
          pipelineStep={pipelineStep}
          terminationReason={terminationReason}
          unresolvedDeclarations={unresolvedDeclarations}
          captureRecommendations={captureRecommendations}
          dataSource={dataSource}
          isProcessing={isProcessing}
          isCompleting={isCompleting}
          onCaptureRecommendedUpload={(pt) => handleRequestCapturePanel(pt, true)}
          onCaptureRecommendedCamera={handleOpenCameraForPanel}
          onCompleteSession={handleCompleteSession}
          onBudgetChange={setCaptureBudget}
        />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 flex-1 items-start">
          {/* Left Column: Image, Coverage, Canvas & Detectability Heatmap */}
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
              recommendedPanel={
                captureRecommendations?.[0]?.targetPanel ||
                multiPanelSummary?.captureGuidance?.recommended_next_panel ||
                null
              }
              hasActiveSession={Boolean(activeInspectionId && dataSource !== 'DEMO_PRESET')}
              onResetSession={resetToCustomInspection}
              onOpenCamera={() => setIsCameraOpen(true)}
              fileInputRef={uploaderInputRef}
            />

            {multiPanelSummary && (
              <MultiPanelCoverageCard
                multiPanelSummary={multiPanelSummary}
                uploadedImages={uploadedImages}
                evidenceCorrelationGroups={evidenceCorrelationGroups}
                activePanelIndex={activePanelIndex}
                onSelectPanelIndex={setActivePanelIndex}
                onRequestCapturePanel={handleRequestCapturePanel}
                onOpenCameraForPanel={handleOpenCameraForPanel}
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

            {detectabilitySummary && (
              <DetectabilityHeatmapCard
                detectabilitySummary={detectabilitySummary}
                negativeEvidence={negativeEvidence}
              />
            )}
          </div>

          {/* Right Column: HITL Editor, Uncertainty, Prominence & Compliance Scorecard */}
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

            {(fontCalibration || measurementIntervals.length > 0) && (
              <FontCalibrationCard
                fontCalibration={fontCalibration}
                measurementIntervals={measurementIntervals}
                rule7Evaluation={evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE') || null}
              />
            )}

            {measurementIntervals.length > 0 && (
              <MeasurementUncertaintyCard
                measurementIntervals={measurementIntervals}
                localCalibrations={localCalibrations}
              />
            )}

            {prominenceAnalysis && <ProminenceRiskCard prominenceAnalysis={prominenceAnalysis} />}

            {mlAnalysis && (
              <MLInsightsCard
                mlAnalysis={mlAnalysis}
                prominenceAnalysis={prominenceAnalysis}
                onOpenBenchmarks={() => setIsMlModalOpen(true)}
                onOpenResearchBenchmarks={() => setIsResearchBenchmarkOpen(true)}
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
              negativeEvidence={negativeEvidence}
              measurementIntervals={measurementIntervals}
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

      <ResearchBenchmarkModal
        isOpen={isResearchBenchmarkOpen}
        onClose={() => setIsResearchBenchmarkOpen(false)}
      />

      <GroundTruthAnnotatorModal
        isOpen={isAnnotatorOpen}
        onClose={() => setIsAnnotatorOpen(false)}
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
