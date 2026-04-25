"use client";

/**
 * useRPPG — Remote Photoplethysmography hook
 *
 * Estimates heart rate and HRV from webcam video by analysing the green
 * channel intensity of a central face ROI across frames.
 *
 * Pipeline:
 *   1. Sample mean-green from face ROI every frame (~30 fps)
 *   2. Gate each frame through two quality checks:
 *      a. Brightness gate: reject if mean green < 40 or > 200
 *      b. Motion gate: reject if frame-to-frame green delta > MOTION_THRESHOLD
 *   3. Track rejection rate over a 150-frame rolling window
 *   4. Only clean frames enter the 30-second filtered buffer
 *   5. Bandpass filter 0.7–3.5 Hz (42–210 BPM) via 2nd-order Butterworth IIR
 *   6. Detect RR peaks → RR intervals (ms)
 *   7. Compute HR (BPM), RMSSD (ms), LF/HF via DFT of resampled RR series
 *   8. Emit every 10 s after a 60-second calibration warm-up
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

// ─── Constants ────────────────────────────────────────────────────────────────

const FS = 30; // Target sampling rate (Hz)
const BUFFER_SECONDS = 30;
const BUFFER_SIZE = FS * BUFFER_SECONDS; // 900 samples

const CALIBRATION_SECONDS = 60;
const EMIT_INTERVAL_SECONDS = 10;

/** Face ROI as fraction of video dimensions (centre region). */
const ROI = { x: 0.3, y: 0.15, w: 0.4, h: 0.45 };

// ── Signal quality constants ──────────────────────────────────────────────────────

/** Minimum and maximum acceptable mean green value for a valid face ROI. */
const BRIGHTNESS_MIN = 40;
const BRIGHTNESS_MAX = 200;

/**
 * Maximum allowed frame-to-frame green channel delta.
 * Sudden large swings indicate motion artifact or lighting transients.
 */
const MOTION_THRESHOLD = 15;

/** Number of recent frames used for the rolling rejection rate calculation. */
const QUALITY_WINDOW = 150; // ~5 seconds at 30 fps

/** Rejection rate above which signal is considered poor. */
const POOR_QUALITY_THRESHOLD = 0.30; // 30 %

// ─── Bandpass filter coefficients (2nd-order Butterworth, fs=30 Hz, 0.7–3.5 Hz)
//
// Derived via bilinear transform:
//   Ω₁ = 60 × tan(π × 0.7/30) = 4.409   (pre-warped 0.7 Hz)
//   Ω₂ = 60 × tan(π × 3.5/30) = 23.03   (pre-warped 3.5 Hz)
//   BW = Ω₂ − Ω₁ = 18.62
//   ωc² = Ω₁ × Ω₂ = 101.6
//   a0 = Ω₀² + BW·Ω₀ + ωc²  where Ω₀=60  →  4818.8
//
// H(z) = [BW·Ω/a0] · (1 − z⁻²) / (1 − α₁·z⁻¹ − α₂·z⁻²)
const BP = {
  b0: 0.2318,  // BW·Ω / a0
  b1: 0.0,
  b2: -0.2318, // −b0
  a1: 1.4521,  // −(−2Ω²+2ωc²)/a0  → makes the sign convention y[n]+a1·y[n-1]+... = ...
  a2: -0.5363, // sign: y[n] = b·x − a·y_prev
};

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RPPGReading {
  heartRate: number;    // BPM
  rmssd: number;        // ms
  lf_hf: number;        // dimensionless ratio
  hrv_stress_score: number; // [0, 1]
}

/** Signal quality determined by the rolling rejection rate. */
export type SignalQuality = "good" | "poor" | "unknown";

export interface RPPGState {
  isCalibrating: boolean;
  /** Seconds remaining in calibration (counts down from 60). */
  calibrationSecondsLeft: number;
  reading: RPPGReading | null;
  /**
   * Current signal quality based on the rolling rejection rate.
   * - 'unknown': fewer than QUALITY_WINDOW frames have been sampled yet
   * - 'good': ≤30 % of recent frames were rejected
   * - 'poor': >30 % of recent frames were rejected
   */
  signalQuality: SignalQuality;
  /** Fraction [0–1] of recently rejected frames. */
  rejectionRate: number;
  /**
   * Attach this ref to the <video> element being sampled,
   * OR pass an externalVideoRef to useRPPG() to share a camera.
   */
  videoRef: React.RefObject<HTMLVideoElement | null>;
}

export interface UseRPPGOptions {
  /**
   * If provided, rPPG will sample from this external video element
   * rather than creating its own. Useful for sharing the camera
   * with usePoseDetection.
   */
  externalVideoRef?: React.RefObject<HTMLVideoElement | null>;
  enabled?: boolean;
}

// ─── DSP helpers ─────────────────────────────────────────────────────────────

function clamp(v: number, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, v));
}

/** 2nd-order Butterworth bandpass filter — stateful application. */
interface BPState {
  x1: number; x2: number;
  y1: number; y2: number;
}

function applyBandpass(x: number, s: BPState): number {
  const y =
    BP.b0 * x +
    BP.b1 * s.x1 +
    BP.b2 * s.x2 +
    BP.a1 * s.y1 +
    BP.a2 * s.y2;
  s.x2 = s.x1; s.x1 = x;
  s.y2 = s.y1; s.y1 = y;
  return y;
}

/**
 * Detect peaks in a signal.
 * Returns sample indices of each peak.
 * Minimum inter-peak distance = samples corresponding to 210 BPM.
 */
function detectPeaks(sig: number[]): number[] {
  const n = sig.length;
  if (n < 3) return [];

  const mean = sig.reduce((a, b) => a + b, 0) / n;
  const variance = sig.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const threshold = mean + 0.3 * Math.sqrt(variance);

  const minGap = Math.floor(FS * 60 / 210); // min samples for max BPM

  const peaks: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (
      sig[i] > threshold &&
      sig[i] > sig[i - 1] &&
      sig[i] > sig[i + 1]
    ) {
      if (peaks.length === 0 || i - peaks[peaks.length - 1] >= minGap) {
        peaks.push(i);
      }
    }
  }
  return peaks;
}

/** Convert peak indices to RR intervals in milliseconds. */
function peaksToRR(peaks: number[]): number[] {
  const rr: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    rr.push(((peaks[i] - peaks[i - 1]) / FS) * 1000);
  }
  return rr;
}

/** RMSSD from RR interval series (ms). */
function computeRMSSD(rr: number[]): number {
  if (rr.length < 2) return 0;
  let sq = 0;
  for (let i = 1; i < rr.length; i++) sq += (rr[i] - rr[i - 1]) ** 2;
  return Math.sqrt(sq / (rr.length - 1));
}

/**
 * Resample irregularly-spaced RR intervals onto a uniform grid (4 Hz).
 * Used as input for frequency-domain analysis.
 */
function resampleRR(rrMs: number[], fsOut = 4): number[] {
  if (rrMs.length < 2) return [];
  const cumSec: number[] = [0];
  for (const rr of rrMs) cumSec.push(cumSec[cumSec.length - 1] + rr / 1000);
  const totalSec = cumSec[cumSec.length - 1];
  const nOut = Math.floor(totalSec * fsOut);
  const out: number[] = [];
  for (let i = 0; i < nOut; i++) {
    const t = i / fsOut;
    let j = 1;
    while (j < cumSec.length - 1 && cumSec[j] < t) j++;
    const alpha = (t - cumSec[j - 1]) / (cumSec[j] - cumSec[j - 1] + 1e-9);
    out.push(rrMs[j - 1] + alpha * (rrMs[j] - rrMs[j - 1]));
  }
  return out;
}

/**
 * Compute spectral power in a frequency band [fMin, fMax] Hz using DFT.
 * Signal is assumed to be sampled at `fsIn` Hz.
 */
function bandPower(sig: number[], fsIn: number, fMin: number, fMax: number): number {
  const n = sig.length;
  if (n < 4) return 0;
  const mean = sig.reduce((a, b) => a + b, 0) / n;
  const det = sig.map((x) => x - mean);
  const kMin = Math.max(0, Math.floor((fMin * n) / fsIn));
  const kMax = Math.min(n / 2, Math.ceil((fMax * n) / fsIn));
  let power = 0;
  for (let k = kMin; k <= kMax; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const θ = (2 * Math.PI * k * i) / n;
      re += det[i] * Math.cos(θ);
      im -= det[i] * Math.sin(θ);
    }
    power += (re * re + im * im) / (n * n);
  }
  return power;
}

/** LF/HF ratio. LF = 0.04–0.15 Hz, HF = 0.15–0.4 Hz (of RR series). */
function computeLFHF(rrMs: number[]): number {
  const resampled = resampleRR(rrMs, 4);
  if (resampled.length < 8) return 1;
  const lf = bandPower(resampled, 4, 0.04, 0.15);
  const hf = bandPower(resampled, 4, 0.15, 0.40);
  return hf < 1e-10 ? lf / 1e-10 : lf / hf;
}

// ─── Green channel sampler ────────────────────────────────────────────────────

/** Off-screen canvas reused across frames for pixel sampling. */
let _canvas: HTMLCanvasElement | null = null;
let _ctx: CanvasRenderingContext2D | null = null;

/**
 * Sample the mean green channel value from the face ROI.
 *
 * Quality gate 1 — Brightness:
 *   Returns null if mean green < BRIGHTNESS_MIN or > BRIGHTNESS_MAX.
 *   Too dark  → not enough light for rPPG.
 *   Too bright → pixel saturation distorts the AC component.
 *
 * @returns Mean green value (0–255) if frame passes, null otherwise.
 */
function sampleGreen(video: HTMLVideoElement): number | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const roiX = Math.floor(ROI.x * vw);
  const roiY = Math.floor(ROI.y * vh);
  const roiW = Math.floor(ROI.w * vw);
  const roiH = Math.floor(ROI.h * vh);

  if (!_canvas) {
    _canvas = document.createElement("canvas");
  }
  _canvas.width = roiW;
  _canvas.height = roiH;
  if (!_ctx) _ctx = _canvas.getContext("2d", { willReadFrequently: true });
  if (!_ctx) return null;

  _ctx.drawImage(video, roiX, roiY, roiW, roiH, 0, 0, roiW, roiH);
  const { data } = _ctx.getImageData(0, 0, roiW, roiH);

  let sum = 0;
  const total = roiW * roiH;
  for (let i = 0; i < data.length; i += 4) sum += data[i + 1]; // G channel
  const meanGreen = sum / total;

  // Brightness gate
  if (meanGreen < BRIGHTNESS_MIN || meanGreen > BRIGHTNESS_MAX) return null;

  return meanGreen;
}

// ─── Main hook ────────────────────────────────────────────────────────────────

export function useRPPG(options?: UseRPPGOptions): RPPGState {
  const enabled = options?.enabled ?? true;
  const ownVideoRef = useRef<HTMLVideoElement | null>(null);
  // Use an external ref if provided (camera already started by another hook)
  const videoRef = options?.externalVideoRef ?? ownVideoRef;

  // Rolling buffer of raw green samples
  const rawBuf = useRef<number[]>([]);
  // Filtered signal buffer (same size, maintained sample-by-sample)
  const filtBuf = useRef<number[]>([]);
  // IIR filter state
  const bpState = useRef<BPState>({ x1: 0, x2: 0, y1: 0, y2: 0 });

  const animRef = useRef<number | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const lastEmitTimeRef = useRef<number>(0);
  const frameTimeRef = useRef<number>(0); // throttle to ~30 fps

  // ── Signal quality state ─────────────────────────────────────────────────────

  /**
   * Rolling window of 1 (rejected) / 0 (accepted) per frame.
   * Length is capped at QUALITY_WINDOW.
   */
  const qualityWindow = useRef<number[]>([]);
  /** Raw green value from the immediately previous frame. Used for motion gate. */
  const prevGreenRef = useRef<number | null>(null);

  const [signalQuality, setSignalQuality] = useState<SignalQuality>("unknown");
  const [rejectionRate, setRejectionRate] = useState(0);

  const [isCalibrating, setIsCalibrating] = useState(true);
  const [calLeft, setCalLeft] = useState(CALIBRATION_SECONDS);
  const [reading, setReading] = useState<RPPGReading | null>(null);
  const loopRef = useRef<(now: number) => void>(() => {});
  const calLeftRef = useRef(CALIBRATION_SECONDS);
  const signalQualityRef = useRef<SignalQuality>("unknown");
  const rejectionRateRef = useRef(0);

  /** Run full HRV analysis and emit a new reading. */
  const analyse = useCallback(() => {
    const sig = filtBuf.current;
    if (sig.length < FS * 5) return; // need at least 5 s

    const peaks = detectPeaks(sig);
    if (peaks.length < 3) return;

    const rr = peaksToRR(peaks);
    const heartRate = clamp(
      60000 / (rr.reduce((a, b) => a + b, 0) / rr.length),
      30,
      220
    );
    const rmssd = computeRMSSD(rr);
    const lf_hf = clamp(computeLFHF(rr), 0, 20);
    const hrv_stress_score = clamp((40 - rmssd) / 40);

    setReading({ heartRate, rmssd, lf_hf, hrv_stress_score });
  }, []);

  const loop = useCallback(
    (now: number) => {
      animRef.current = requestAnimationFrame(loopRef.current);

      // Throttle to FS fps
      if (now - frameTimeRef.current < 1000 / FS) return;
      frameTimeRef.current = now;

      const video = videoRef.current;
      if (!video) return;

      // Initialise start time
      if (startTimeRef.current === null) startTimeRef.current = now;
      const elapsed = (now - startTimeRef.current) / 1000; // seconds

      // Update calibration countdown
      const left = Math.max(0, CALIBRATION_SECONDS - elapsed);
      const nextCalLeft = Math.ceil(left);
      if (nextCalLeft !== calLeftRef.current) {
        calLeftRef.current = nextCalLeft;
        setCalLeft(nextCalLeft);
      }
      if (elapsed >= CALIBRATION_SECONDS && isCalibrating) {
        setIsCalibrating(false);
      }

      // ── Sample + quality gate ─────────────────────────────────────────────

      // Gate 1: Brightness — sampleGreen() returns null if out of range
      const g = sampleGreen(video);

      // Gate 2: Motion artifact — sudden large delta between frames
      let rejected = false;
      if (g === null) {
        // Brightness gate failed
        rejected = true;
      } else if (
        prevGreenRef.current !== null &&
        Math.abs(g - prevGreenRef.current) > MOTION_THRESHOLD
      ) {
        // Motion gate failed — large inter-frame spike
        rejected = true;
      }

      // Update previous green (use last good sample to avoid drift)
      if (!rejected && g !== null) prevGreenRef.current = g;

      // ── Rolling quality window ──────────────────────────────────────────

      qualityWindow.current.push(rejected ? 1 : 0);
      if (qualityWindow.current.length > QUALITY_WINDOW)
        qualityWindow.current.shift();

      if (qualityWindow.current.length >= QUALITY_WINDOW) {
        const rate =
          qualityWindow.current.reduce((a, b) => a + b, 0) /
          QUALITY_WINDOW;
        const roundedRate = Math.round(rate * 100) / 100;
        if (roundedRate !== rejectionRateRef.current) {
          rejectionRateRef.current = roundedRate;
          setRejectionRate(roundedRate);
        }
        const nextQuality =
          rate > POOR_QUALITY_THRESHOLD ? "poor" : "good";
        if (nextQuality !== signalQualityRef.current) {
          signalQualityRef.current = nextQuality;
          setSignalQuality(nextQuality);
        }
      }

      // ── Push to buffers only if frame is clean ───────────────────────────

      if (!rejected && g !== null) {
        rawBuf.current.push(g);
        if (rawBuf.current.length > BUFFER_SIZE)
          rawBuf.current.shift();

        // Apply bandpass filter sample-by-sample
        const filtered = applyBandpass(g, bpState.current);
        filtBuf.current.push(filtered);
        if (filtBuf.current.length > BUFFER_SIZE)
          filtBuf.current.shift();
      }

      // Emit every EMIT_INTERVAL_SECONDS after calibration
      if (
        elapsed >= CALIBRATION_SECONDS &&
        now - lastEmitTimeRef.current >= EMIT_INTERVAL_SECONDS * 1000
      ) {
        lastEmitTimeRef.current = now;
        analyse();
      }
    },
    [isCalibrating, analyse, videoRef]
  );

  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  useEffect(() => {
    if (!enabled) return;
    animRef.current = requestAnimationFrame(loopRef.current);
    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [enabled]);

  return {
    isCalibrating,
    calibrationSecondsLeft: calLeft,
    reading,
    signalQuality,
    rejectionRate,
    videoRef,
  };
}

// ─── HRVIndicator Component ───────────────────────────────────────────────────

interface HRVIndicatorProps {
  state: RPPGState;
  className?: string;
}

export function HRVIndicator({ state, className }: HRVIndicatorProps) {
  const { isCalibrating, calibrationSecondsLeft, reading, signalQuality, rejectionRate } = state;
  const poorSignal = signalQuality === "poor";

  const bpm = reading?.heartRate ?? 0;
  const rmssd = reading?.rmssd ?? 0;
  const pulseDuration = bpm > 0 ? `${(60 / bpm).toFixed(2)}s` : "1s";

  // RMSSD bar: healthy range 20–80 ms → map to 0–100%
  const rmssdPct = clamp((rmssd - 0) / 80) * 100;

  // Stress score colour
  const stressScore = reading?.hrv_stress_score ?? 0;
  const ringColor =
    stressScore < 0.35
      ? "#10b981" // emerald — calm
      : stressScore < 0.65
      ? "#eab308" // yellow — moderate
      : "#f43f5e"; // rose — high

  return (
    <div
      className={`flex flex-col items-center gap-4 select-none ${className ?? ""}`}
    >
      {/* Pulsing ring + BPM */}
      <div className="relative flex items-center justify-center">
        {/* Outer pulsing ring */}
        <div
          className="absolute rounded-full opacity-40"
          style={{
            width: 88,
            height: 88,
            background: isCalibrating ? "#6b7280" : ringColor,
            animation: isCalibrating
              ? "none"
              : `hrv-pulse ${pulseDuration} ease-in-out infinite`,
          }}
        />
        {/* Inner solid circle */}
        <div
          className="relative flex flex-col items-center justify-center rounded-full z-10 transition-colors duration-700"
          style={{
            width: 72,
            height: 72,
            background: isCalibrating ? "#374151" : ringColor + "33",
            border: `2px solid ${isCalibrating ? "#4b5563" : ringColor}`,
          }}
        >
          {isCalibrating ? (
            <span className="text-xs text-gray-400 font-medium text-center leading-tight px-1">
              Calibrating
              <br />
              {calibrationSecondsLeft}s
            </span>
          ) : (
            <>
              <span
                className="text-xl font-bold leading-none"
                style={{ color: ringColor }}
              >
                {bpm > 0 ? Math.round(bpm) : "--"}
              </span>
              <span className="text-[10px] text-gray-400 font-medium tracking-wide">
                BPM
              </span>
            </>
          )}
        </div>
      </div>

      {/* RMSSD bar */}
      <div className="w-full max-w-[120px]">
        <div className="flex justify-between items-center mb-1">
          <span className="text-[10px] text-gray-500 font-medium">RMSSD</span>
          <span className="text-[10px] font-semibold text-gray-300">
            {rmssd > 0 ? `${rmssd.toFixed(0)} ms` : "--"}
          </span>
        </div>
        <div className="h-1.5 w-full bg-gray-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-1000"
            style={{
              width: `${rmssdPct}%`,
              background: `linear-gradient(to right, #f43f5e, #eab308, #10b981)`,
            }}
          />
        </div>
        <div className="flex justify-between mt-0.5">
          <span className="text-[9px] text-gray-600">Low HRV</span>
          <span className="text-[9px] text-gray-600">High HRV</span>
        </div>
      </div>

      {/* LF/HF badge */}
      {reading && !isCalibrating && (
        <div className="text-[10px] text-gray-500">
          LF/HF{" "}
          <span className="text-gray-300 font-medium">
            {reading.lf_hf.toFixed(2)}
          </span>
        </div>
      )}

      {/* ── Signal quality warning ─────────────────────────────────────── */}
      {poorSignal && (
        <div
          className="w-full max-w-[160px] px-2.5 py-2 rounded-lg text-center"
          style={{
            background: "rgba(234,179,8,0.10)",
            border: "1px solid rgba(234,179,8,0.25)",
            animation: "sq-pulse 2s ease-in-out infinite",
          }}
        >
          <p className="text-[10px] font-semibold text-yellow-400 leading-tight">
            ⚠ Poor signal
          </p>
          <p className="text-[9px] text-yellow-600 mt-0.5 leading-tight">
            Improve lighting
          </p>
          <p className="text-[9px] text-gray-600 mt-1 tabular-nums">
            {Math.round((rejectionRate ?? 0) * 100)}% frames rejected
          </p>
        </div>
      )}

      {/* Good-signal indicator (subtle) */}
      {signalQuality === "good" && !isCalibrating && (
        <div className="flex items-center gap-1">
          <span
            className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400"
            style={{ animation: "sq-blink 3s ease-in-out infinite" }}
          />
          <span className="text-[9px] text-emerald-600 font-medium">Good signal</span>
        </div>
      )}

      {/* Keyframe injection */}
      <style>{`
        @keyframes hrv-pulse {
          0%   { transform: scale(1);    opacity: 0.45; }
          30%  { transform: scale(1.35); opacity: 0.15; }
          100% { transform: scale(1);    opacity: 0.45; }
        }
        @keyframes sq-pulse {
          0%, 100% { opacity: 0.85; }
          50%       { opacity: 1;    }
        }
        @keyframes sq-blink {
          0%, 100% { opacity: 0.5; }
          50%       { opacity: 1;   }
        }
      `}</style>
    </div>
  );
}
