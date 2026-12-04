import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle, AlertCircle, RefreshCw, XCircle } from './Icons';
import { analyzeFramePose } from '../utils/poseAnalyzer';
import { trapDialogFocusKeyDown } from '../services/clientComplianceEngine';

const ANALYSIS_W = 160;
const ANALYSIS_H = 120;
const HOLD_TARGET_MS = 950;

const PANEL_CHOICES = ['AUTO', 'PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM'];

export default function PoseCameraModal({
  isOpen,
  onClose,
  selectedPanelType = 'PDP',
  onPanelTypeChange,
  capturedPanels = [],
  packageShape = 'RECTANGULAR',
  isProcessing = false,
  multiPanelSummary = null,
  onCaptureImage,
}) {
  const videoRef = useRef(null);
  const analysisCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const prevLumaRef = useRef(null);
  const lastCapturedSigRef = useRef(null);
  const lastCaptureAtRef = useRef(0);
  const holdStartRef = useRef(null);
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  const [facingMode, setFacingMode] = useState('environment');
  const [autoCapture, setAutoCapture] = useState(true);
  const [requireNewPose, setRequireNewPose] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [streamReady, setStreamReady] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [poseState, setPoseState] = useState({
    ready: false,
    statusCode: 'INIT',
    guidance: 'Initializing camera stream...',
    checks: {
      hasPackage: false,
      isCentered: false,
      isSharp: false,
      lowGlare: true,
      isSteady: false,
      isNewPose: true,
    },
    metrics: {},
  });

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try { track.stop(); } catch { /* ignore */ }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStreamReady(false);
  }, []);

  const startCamera = useCallback(async (mode) => {
    stopCamera();
    setCameraError(null);
    setHoldProgress(0);
    holdStartRef.current = null;
    prevLumaRef.current = null;

    if (!navigator?.mediaDevices?.getUserMedia) {
      setCameraError('Camera API is not supported in this browser/context (requires HTTPS or localhost).');
      return;
    }

    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 2560 },
            height: { ideal: 1440 },
          },
          audio: false,
        });
      } catch {
        // Fallback for older webcams that reject ideal constraints
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      // Request continuous autofocus when supported by the camera hardware
      const videoTrack = stream.getVideoTracks()?.[0];
      if (videoTrack?.getCapabilities && videoTrack?.applyConstraints) {
        try {
          const caps = videoTrack.getCapabilities();
          if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
            await videoTrack.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
          }
        } catch {
          /* Ignore unsupported hardware constraint */
        }
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setStreamReady(true);
      }
    } catch (err) {
      setCameraError(
        err?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Please allow camera access in your browser settings and retry.'
          : err?.message || 'Unable to access camera hardware.'
      );
    }
  }, [stopCamera]);

  useEffect(() => {
    if (!isOpen) return undefined;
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
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      lastCapturedSigRef.current = null;
      setRequireNewPose(false);
      return undefined;
    }
    startCamera(facingMode);
    return () => stopCamera();
  }, [isOpen, facingMode, startCamera, stopCamera]);

  const captureCurrentFrame = useCallback((latestSignature = null) => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = video.videoWidth;
    exportCanvas.height = video.videoHeight;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, exportCanvas.width, exportCanvas.height);

    setShutterFlash(true);
    setTimeout(() => setShutterFlash(false), 260);

    if (latestSignature) {
      lastCapturedSigRef.current = latestSignature;
    }
    lastCaptureAtRef.current = Date.now();
    holdStartRef.current = null;
    setHoldProgress(0);
    setRequireNewPose(true);

    exportCanvas.toBlob(
      (blob) => {
        if (!blob) return;
        const captureTag =
          selectedPanelType === 'AUTO'
            ? poseState.predictedSide?.panelType || 'auto'
            : selectedPanelType;
        const filename = `${captureTag.toLowerCase()}-pose-${Date.now()}.jpg`;
        const file = new File([blob], filename, { type: 'image/jpeg' });
        onCaptureImage?.(file, selectedPanelType);
      },
      'image/jpeg',
      0.96
    );
  }, [onCaptureImage, selectedPanelType, poseState.predictedSide]);

  // Real-time Pose, Sharpness, Glare & Motion Hold Loop (~8 FPS)
  useEffect(() => {
    if (!isOpen || !streamReady) return undefined;

    if (!analysisCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = ANALYSIS_W;
      c.height = ANALYSIS_H;
      analysisCanvasRef.current = c;
    }

    const timer = setInterval(() => {
      const video = videoRef.current;
      const canvas = analysisCanvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
      const imageData = ctx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);

      const analysis = analyzeFramePose({
        rgbaData: imageData.data,
        width: ANALYSIS_W,
        height: ANALYSIS_H,
        prevLuma: prevLumaRef.current,
        lastCapturedSignature: lastCapturedSigRef.current,
        requireNewPose,
        targetPanel: selectedPanelType,
        capturedPanels,
      });

      prevLumaRef.current = analysis.luma;
      setPoseState(analysis);

      const cooldownPassed = Date.now() - lastCaptureAtRef.current > 2200;
      if (autoCapture && !isProcessing && cooldownPassed && analysis.ready) {
        if (!holdStartRef.current) {
          holdStartRef.current = Date.now();
        }
        const elapsed = Date.now() - holdStartRef.current;
        const pct = Math.min(100, Math.round((elapsed / HOLD_TARGET_MS) * 100));
        setHoldProgress(pct);

        if (elapsed >= HOLD_TARGET_MS) {
          captureCurrentFrame(analysis.signature);
        }
      } else {
        holdStartRef.current = null;
        setHoldProgress(0);
      }
    }, 125);

    return () => clearInterval(timer);
  }, [isOpen, streamReady, autoCapture, isProcessing, requireNewPose, selectedPanelType, capturedPanels, captureCurrentFrame]);

  if (!isOpen) return null;

  const isComplete = Boolean(multiPanelSummary?.allPanelsCovered);
  const { checks = {}, ready, guidance, statusCode, predictedSide } = poseState;
  const activeTargetLabel =
    selectedPanelType === 'AUTO'
      ? predictedSide?.panelType || 'AUTO'
      : selectedPanelType;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Live Pose-Guided Camera Capture"
    >
      <div
        ref={dialogRef}
        className="bg-slate-900 text-white rounded-2xl border border-slate-700 w-full max-w-3xl overflow-hidden shadow-2xl flex flex-col max-h-[94vh]"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-900">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center">
              <Camera className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white leading-tight">
                Live Pose-Guided Auto-Capture
              </h2>
              <p className="text-[11px] text-slate-400">
                Hold each package surface steady inside the alignment frame for automatic snap & OCR
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoCapture((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                autoCapture
                  ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-800 text-slate-300 border-slate-700'
              }`}
            >
              Auto-Snap: {autoCapture ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              title="Switch front/back camera"
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Flip
            </button>

            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close camera"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <XCircle className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Target Surface Selector Bar */}
        <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-400 mr-1">Target Panel:</span>
            {PANEL_CHOICES.map((pt) => {
              const isSelected = selectedPanelType === pt;
              const isCaptured = capturedPanels.includes(pt);
              return (
                <button
                  key={pt}
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    onPanelTypeChange?.(pt);
                    holdStartRef.current = null;
                    setHoldProgress(0);
                  }}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-600 text-white border-blue-500'
                      : isCaptured
                      ? 'bg-emerald-950/70 text-emerald-300 border-emerald-700/60'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  {pt === 'AUTO' ? 'Auto-ID Side' : pt}{pt !== 'AUTO' && isCaptured ? ' ✓' : ''}
                </button>
              );
            })}
          </div>

          {requireNewPose && (
            <button
              type="button"
              onClick={() => {
                lastCapturedSigRef.current = null;
                setRequireNewPose(false);
              }}
              className="text-[11px] text-amber-300 hover:text-amber-200 underline cursor-pointer"
            >
              Recapture same angle
            </button>
          )}
        </div>

        {/* Live Video + Pose HUD */}
        <div className="relative bg-black flex-1 min-h-[280px] sm:min-h-[380px] flex items-center justify-center overflow-hidden">
          {cameraError ? (
            <div role="alert" className="p-6 max-w-md text-center flex flex-col items-center gap-3">
              <AlertCircle className="w-10 h-10 text-rose-400" />
              <p className="text-xs sm:text-sm text-rose-200">{cameraError}</p>
              <button
                type="button"
                onClick={() => startCamera(facingMode)}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white cursor-pointer"
              >
                Retry Camera Access
              </button>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full max-h-[58vh] object-contain"
              />

              {/* Shutter Flash */}
              {shutterFlash && (
                <div className="absolute inset-0 bg-white/80 pointer-events-none transition-opacity" />
              )}

              {/* Pose Guide Frame */}
              <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                <div
                  className={`relative transition-all duration-150 rounded-xl border-2 ${
                    packageShape === 'CYLINDRICAL' ? 'w-[54%] h-[78%]' : 'w-[68%] h-[76%]'
                  } ${
                    isProcessing
                      ? 'border-blue-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]'
                      : ready
                      ? 'border-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)]'
                      : statusCode === 'GLARE' || statusCode === 'BLURRY'
                      ? 'border-amber-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.48)]'
                      : 'border-white/70 shadow-[0_0_0_9999px_rgba(2,6,23,0.5)]'
                  }`}
                >
                  {/* Corner Brackets */}
                  <span className="absolute -top-1 -left-1 w-5 h-5 border-t-4 border-l-4 border-current rounded-tl-md" />
                  <span className="absolute -top-1 -right-1 w-5 h-5 border-t-4 border-r-4 border-current rounded-tr-md" />
                  <span className="absolute -bottom-1 -left-1 w-5 h-5 border-b-4 border-l-4 border-current rounded-bl-md" />
                  <span className="absolute -bottom-1 -right-1 w-5 h-5 border-b-4 border-r-4 border-current rounded-br-md" />

                  {/* Hold Lock Progress Bar */}
                  {holdProgress > 0 && !isProcessing && (
                    <div className="absolute bottom-3 left-4 right-4 bg-slate-950/80 rounded-full p-1 border border-emerald-400/50">
                      <div
                        className="h-2 rounded-full bg-emerald-400 transition-all duration-100"
                        style={{ width: `${holdProgress}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Top Guidance & Live Auto-ID Banner */}
              <div className="absolute top-3 left-3 right-3 flex flex-col items-center gap-1.5 pointer-events-none">
                <div
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold backdrop-blur-md border shadow-lg flex items-center gap-2 ${
                    isProcessing
                      ? 'bg-blue-950/85 text-blue-200 border-blue-400/50'
                      : ready
                      ? 'bg-emerald-950/85 text-emerald-200 border-emerald-400/60'
                      : 'bg-slate-950/80 text-slate-100 border-slate-700'
                  }`}
                >
                  {ready && !isProcessing && <CheckCircle className="w-3.5 h-3.5 text-emerald-400" />}
                  <span>
                    {isProcessing
                      ? `Running OCR & identifying ${activeTargetLabel}...`
                      : holdProgress > 0
                      ? `Locked ${activeTargetLabel} — auto-capturing (${holdProgress}%)`
                      : guidance}
                  </span>
                </div>

                {checks.hasPackage && predictedSide && (
                  <div className="px-3 py-1 rounded-full text-[11px] font-medium bg-indigo-950/85 text-indigo-200 border border-indigo-400/50 backdrop-blur-md shadow">
                    Identified Side:{' '}
                    <strong className="text-white">{predictedSide.panelType}</strong>{' '}
                    ({Math.round((predictedSide.confidence || 0) * 100)}%) · {predictedSide.reason}
                  </div>
                )}
              </div>

              {/* Bottom Telemetry Strip */}
              <div className="absolute bottom-3 left-3 right-3 flex flex-wrap justify-center gap-1.5 pointer-events-none">
                {[
                  { label: 'Item Present', ok: checks.hasPackage },
                  { label: 'Pose Centered', ok: checks.isCentered },
                  { label: 'Focus', ok: checks.isSharp },
                  { label: 'Low Glare', ok: checks.lowGlare },
                  { label: 'Held Steady', ok: checks.isSteady },
                ].map((item) => (
                  <span
                    key={item.label}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border backdrop-blur-xs ${
                      item.ok
                        ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
                        : 'bg-slate-900/80 text-slate-400 border-slate-700'
                    }`}
                  >
                    {item.label}: {item.ok ? 'OK' : '…'}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-slate-400">
            {capturedPanels.length > 0 ? (
              <span>
                Captured panels: <strong className="text-slate-200">{capturedPanels.join(', ')}</strong>
              </span>
            ) : (
              <span>Align package label flat in box — auto-captures when steady & sharp</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!streamReady || isProcessing}
              onClick={() => captureCurrentFrame(poseState.signature)}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              Snap {activeTargetLabel} Now
            </button>

            <button
              type="button"
              onClick={onClose}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                isComplete
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
              }`}
            >
              {isComplete ? 'Done — View Report' : 'Close'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
