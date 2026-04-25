"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DrawingUtils,
  FilesetResolver,
  NormalizedLandmark,
  PoseLandmarker,
} from "@mediapipe/tasks-vision";

// ─── Constants ────────────────────────────────────────────────────────────────

const WASM_CDN =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm";

// Lite model from MediaPipe's CDN. For higher accuracy swap to "full".
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

/** How many past frames to accumulate for fidget rate calculation. */
const FIDGET_WINDOW = 10;
const DETECTION_INTERVAL_MS = 100;

/**
 * Pose landmark indices (BlazePose full body).
 * https://developers.google.com/mediapipe/solutions/vision/pose_landmarker
 */
const LM = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
};

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PoseFeatures {
  /** Raw landmarks for the first detected pose (33 points), or null if none. */
  landmarks: NormalizedLandmark[] | null;
  /** Absolute shoulder-to-horizontal slump angle in degrees (0 = level). */
  shoulderSlumpAngle: number;
  /** Normalized forward head-lean score [0, 1]. */
  headTiltAngle: number;
  /** Aggregate landmark movement rate averaged over last N frames [0, 1]. */
  fidgetRate: number;
  /** Combined weighted pose stress score [0, 1]. */
  poseStressScore: number;
}

/**
 * Lifecycle state of the MediaPipe WASM model.
 *
 * - 'idle'    : not yet started
 * - 'loading' : FilesetResolver + PoseLandmarker are initialising
 * - 'ready'   : model loaded successfully, detection loop running
 * - 'error'   : initialisation failed (timeout or network/WASM error)
 */
export type ModelState = "idle" | "loading" | "ready" | "error";

// ─── Math helpers ─────────────────────────────────────────────────────────────

function clamp(v: number, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Shoulder slump angle: angle between the shoulder line and a perfect
 * horizontal. Returns degrees — 0 means level, higher = more slump/tilt.
 */
function computeSlumpAngle(ls: NormalizedLandmark, rs: NormalizedLandmark) {
  const dy = rs.y - ls.y;
  const dx = rs.x - ls.x;
  return Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
}

/**
 * Head tilt / forward lean score.
 * Computes how far the nose is below the mid-shoulder line (positive y = down
 * in normalised coordinates). Mapped to [0, 1] where 1 means the nose has
 * dropped as far as 15% of image height below the shoulder midpoint.
 */
function computeHeadTilt(
  nose: NormalizedLandmark,
  ls: NormalizedLandmark,
  rs: NormalizedLandmark
): number {
  const midShoulderY = (ls.y + rs.y) / 2;
  const lean = nose.y - midShoulderY; // positive = nose has dropped below shoulders
  // Typical healthy range: nose is 15–25% above shoulder midpoint (lean is negative)
  // A large positive value means significant forward/downward head lean
  const MAX_LEAN = 0.15; // treat ≥ 15% below shoulder as maximum stress
  return clamp(lean / MAX_LEAN);
}

/**
 * Total Euclidean movement across all 33 landmarks between consecutive frames.
 * We keep a rolling buffer of FIDGET_WINDOW frames and average the per-frame
 * motion to get a stable rate.
 */
function computeFidgetRate(
  history: NormalizedLandmark[][]
): number {
  if (history.length < 2) return 0;

  let totalMotion = 0;
  let frameCount = 0;

  for (let f = 1; f < history.length; f++) {
    const prev = history[f - 1];
    const curr = history[f];
    let frameMotion = 0;
    const n = Math.min(prev.length, curr.length);
    for (let i = 0; i < n; i++) {
      const dx = curr[i].x - prev[i].x;
      const dy = curr[i].y - prev[i].y;
      frameMotion += Math.sqrt(dx * dx + dy * dy);
    }
    totalMotion += frameMotion / n; // per-landmark average motion for this frame
    frameCount++;
  }

  const avgMotion = totalMotion / frameCount;
  // Empirically: motion > 0.015 per frame per landmark feels very fidgety
  const MAX_MOTION = 0.015;
  return clamp(avgMotion / MAX_MOTION);
}

/**
 * Combine three pose sub-scores into a single [0, 1] stress score.
 * Weights: slump 40%, head-tilt 35%, fidget 25%.
 */
function computePoseStressScore(
  slumpDeg: number,
  headTiltScore: number,
  fidget: number
): number {
  // Normalize slump: treat 30° as fully stressed
  const normalizedSlump = clamp(slumpDeg / 30);
  return clamp(
    0.4 * normalizedSlump + 0.35 * headTiltScore + 0.25 * fidget
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function usePoseDetection({ enabled = true }: { enabled?: boolean } = {}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const detectRef = useRef<() => void>(() => {});
  const lastTimestampRef = useRef<number>(-1);
  const lastDetectionTimeRef = useRef<number>(0);

  /** Rolling buffer of landmark snapshots for fidget computation. */
  const historyRef = useRef<NormalizedLandmark[][]>([]);

  // ── Model loading state ─────────────────────────────────────────────────────

  const [modelState, setModelState] = useState<ModelState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** Incrementing this counter re-triggers the init useEffect (retry). */
  const [retryCount, setRetryCount] = useState(0);

  const retry = useCallback(() => {
    setModelState("idle");
    setErrorMessage(null);
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    setRetryCount((c) => c + 1);
  }, []);

  const [features, setFeatures] = useState<PoseFeatures>({
    landmarks: null,
    shoulderSlumpAngle: 0,
    headTiltAngle: 0,
    fidgetRate: 0,
    poseStressScore: 0,
  });

  // ── Initialise MediaPipe ─────────────────────────────────────────────────

  const initLandmarker = useCallback(async () => {
    setModelState("loading");
    setErrorMessage(null);

    const TIMEOUT_MS = 10_000;

    const initPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
      const landmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      return landmarker;
    })();

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(`MediaPipe init timed out after ${TIMEOUT_MS / 1000}s`)
          ),
        TIMEOUT_MS
      )
    );

    try {
      const landmarker = await Promise.race([initPromise, timeoutPromise]);
      landmarkerRef.current = landmarker;
      setModelState("ready");
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unknown error during MediaPipe initialisation";
      // Log the full error object for debugging
      console.error("[usePoseDetection] MediaPipe init failed:", err);
      setErrorMessage(msg);
      setModelState("error");
    }
  }, []);

  // ── Webcam ────────────────────────────────────────────────────────────────

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: 640, height: 480 },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err) {
      console.error("Camera access error:", err);
    }
  }, []);

  // ── Detection loop ────────────────────────────────────────────────────────

  const detect = useCallback(() => {
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;

    if (!video || !landmarker || video.readyState < 2) {
      animFrameRef.current = requestAnimationFrame(detectRef.current);
      return;
    }

    const now = performance.now();
    if (now - lastDetectionTimeRef.current < DETECTION_INTERVAL_MS) {
      animFrameRef.current = requestAnimationFrame(detectRef.current);
      return;
    }
    lastDetectionTimeRef.current = now;

    // Guard: MediaPipe requires monotonically increasing timestamps.
    if (now <= lastTimestampRef.current) {
      animFrameRef.current = requestAnimationFrame(detectRef.current);
      return;
    }
    lastTimestampRef.current = now;

    const result = landmarker.detectForVideo(video, now);
    const pose = result.landmarks[0] ?? null;

    if (pose) {
      // Update rolling frame history
      const history = historyRef.current;
      history.push(pose);
      if (history.length > FIDGET_WINDOW) history.shift();

      const ls = pose[LM.LEFT_SHOULDER];
      const rs = pose[LM.RIGHT_SHOULDER];
      const nose = pose[LM.NOSE];

      const shoulderSlumpAngle = computeSlumpAngle(ls, rs);
      const headTiltAngle = computeHeadTilt(nose, ls, rs);
      const fidgetRate = computeFidgetRate(history);
      const poseStressScore = computePoseStressScore(
        shoulderSlumpAngle,
        headTiltAngle,
        fidgetRate
      );

      setFeatures({
        landmarks: pose,
        shoulderSlumpAngle,
        headTiltAngle,
        fidgetRate,
        poseStressScore,
      });
    } else {
      // No pose detected — reset history
      historyRef.current = [];
      setFeatures((prev) => ({ ...prev, landmarks: null }));
    }

    animFrameRef.current = requestAnimationFrame(detectRef.current);
  }, []);

  useEffect(() => {
    detectRef.current = detect;
  }, [detect]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;

    (async () => {
      await initLandmarker();
      if (stopped) return; // unmounted or retry triggered during init
      // Only start camera + detection if model loaded successfully
      if (landmarkerRef.current) {
        await startCamera();
        if (!stopped) animFrameRef.current = requestAnimationFrame(detectRef.current);
      }
    })();

    return () => {
      stopped = true;
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      landmarkerRef.current?.close();
    };
  // retryCount forces re-execution on retry
  }, [enabled, initLandmarker, startCamera, detect, retryCount]);

  return { videoRef, features, modelState, errorMessage, retry };
}

// ─── PoseCamera Component ─────────────────────────────────────────────────────

import React, { useEffect as useEff, useRef as useR } from "react";

interface PoseCameraProps {
  /** The video element ref produced by usePoseDetection. */
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Current landmarks, used to draw the skeleton overlay. */
  landmarks: NormalizedLandmark[] | null;
  /** Model lifecycle state — used to show loading / error overlays. */
  modelState?: ModelState;
  /** Error message emitted when modelState === 'error'. */
  errorMessage?: string | null;
  /** Callback to restart MediaPipe initialisation. */
  retry?: () => void;
  className?: string;
}

export function PoseCamera({
  videoRef,
  landmarks,
  modelState = "ready",
  errorMessage,
  retry,
  className,
}: PoseCameraProps) {
  const canvasRef = useR<HTMLCanvasElement>(null);
  const drawingUtilsRef = useR<DrawingUtils | null>(null);

  useEff(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    drawingUtilsRef.current = new DrawingUtils(ctx);
    return () => {
      drawingUtilsRef.current = null;
    };
  }, []);

  useEff(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const drawingUtils = drawingUtilsRef.current;
    if (!canvas || !video) return;

    // Match canvas dimensions to video
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;

    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (landmarks && drawingUtils) {
      drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
        color: "rgba(99, 102, 241, 0.8)", // indigo
        lineWidth: 2,
      });
      drawingUtils.drawLandmarks(landmarks, {
        color: "rgba(168, 85, 247, 0.9)", // purple
        fillColor: "rgba(255,255,255,0.6)",
        lineWidth: 1,
        radius: 3,
      });
    }
  }, [landmarks, videoRef]);

  return (
    <div className={`relative overflow-hidden rounded-2xl bg-black ${className ?? ""}`}>
      <video
        ref={videoRef}
        className="w-full h-full object-cover scale-x-[-1]" /* mirror for selfie view */
        playsInline
        muted
      />
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full scale-x-[-1] pointer-events-none"
        style={{ opacity: 0.85 }}
      />

      {/* ── Loading overlay ──────────────────────────────────────────── */}
      {(modelState === "idle" || modelState === "loading") && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-4"
          style={{ background: "rgba(3,7,18,0.80)", backdropFilter: "blur(6px)" }}
          aria-live="polite"
          aria-label="Loading pose model"
        >
          {/* Spinner */}
          <div
            className="w-10 h-10 rounded-full border-2 border-gray-700"
            style={{
              borderTopColor: "#6366f1",
              animation: "pose-spin 0.9s linear infinite",
            }}
          />
          <div className="flex flex-col items-center gap-1 text-center">
            <p className="text-sm font-semibold text-white">Loading pose model…</p>
            <p className="text-xs text-gray-500 max-w-[180px] leading-relaxed">
              Downloading MediaPipe WASM — this takes a few seconds on first load.
            </p>
          </div>

          <style>{`
            @keyframes pose-spin {
              to { transform: rotate(360deg); }
            }
          `}</style>
        </div>
      )}

      {/* ── Error overlay ─────────────────────────────────────────────── */}
      {modelState === "error" && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-6 text-center"
          style={{ background: "rgba(3,7,18,0.90)", backdropFilter: "blur(8px)" }}
          role="alert"
          aria-label="Pose model error"
        >
          {/* Error icon */}
          <div
            className="w-12 h-12 rounded-full flex items-center justify-center text-xl"
            style={{ background: "rgba(244,63,94,0.15)", border: "1px solid rgba(244,63,94,0.3)" }}
          >
            ✕
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-bold text-rose-400">Pose model failed to load</p>
            {errorMessage && (
              <p
                className="text-[11px] text-gray-500 font-mono leading-relaxed break-words max-w-[240px]"
                title={errorMessage}
              >
                {errorMessage.length > 80
                  ? errorMessage.slice(0, 80) + "…"
                  : errorMessage}
              </p>
            )}
            <p className="text-[10px] text-gray-600">
              Check your network connection and try again.
            </p>
          </div>

          {retry && (
            <button
              onClick={retry}
              className="
                px-5 py-2.5 rounded-xl text-sm font-semibold text-white
                transition-all duration-150 active:scale-95
                focus:outline-none focus:ring-2 focus:ring-indigo-500/50
              "
              style={{ background: "rgba(99,102,241,0.85)" }}
              aria-label="Retry loading pose model"
            >
              ↺ Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}
