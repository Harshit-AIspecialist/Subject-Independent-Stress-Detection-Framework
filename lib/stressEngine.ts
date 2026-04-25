/**
 * Fused Stress Score Engine
 *
 * Combines three signal modalities into a single stress score:
 *   - HRV (heart rate variability) — weight: 0.5
 *   - Pose score (postural stress)  — weight: 0.3
 *   - Self-report (1–10 scale)      — weight: 0.2
 *
 * The fused score is mapped to a 4-level ordinal scale:
 *   Level 1 (Low):      score < 0.35
 *   Level 2 (Moderate):  0.35 ≤ score < 0.55
 *   Level 3 (High):      0.55 ≤ score < 0.75
 *   Level 4 (Critical):  score ≥ 0.75
 */

// ── Weights ──────────────────────────────────────────────────────────
const W_HRV = 0.5;
const W_POSE = 0.3;
const W_SELF = 0.2;

// ── Thresholds ───────────────────────────────────────────────────────
const THRESHOLDS = {
  LOW: 0.35,
  MODERATE: 0.55,
  HIGH: 0.75,
} as const;

// ── Helpers ──────────────────────────────────────────────────────────

/** Clamp a value between min and max. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Normalize HRV RMSSD → [0, 1] stress scale.
 *
 * Lower RMSSD → higher stress.
 * Formula: (40 - rmssd) / 40, clamped to [0, 1].
 *
 * @param rmssd — HRV RMSSD value in ms (typical range: ~10–80 ms)
 */
export function normalizeHrv(rmssd: number): number {
  return clamp((40 - rmssd) / 40, 0, 1);
}

/**
 * Normalize pose score — already on a [0, 1] scale.
 * Clamped for safety in case of out-of-range inputs.
 *
 * @param poseScore — postural stress metric, 0 (relaxed) to 1 (stressed)
 */
export function normalizePose(poseScore: number): number {
  return clamp(poseScore, 0, 1);
}

/**
 * Normalize self-report score from [1, 10] → [0, 1].
 * Formula: (score - 1) / 9.
 *
 * @param score — user self-reported stress level, 1 (none) to 10 (extreme)
 */
export function normalizeSelfReport(score: number): number {
  return clamp((score - 1) / 9, 0, 1);
}

/**
 * Determine the ordinal stress level from a fused score.
 */
function scoreToLevel(score: number): 1 | 2 | 3 | 4 {
  if (score < THRESHOLDS.LOW) return 1;
  if (score < THRESHOLDS.MODERATE) return 2;
  if (score < THRESHOLDS.HIGH) return 3;
  return 4;
}

// ── Public API ───────────────────────────────────────────────────────

export interface FusedStressResult {
  /** Continuous fused stress score in [0, 1]. */
  score: number;
  /** Ordinal stress level: 1 (Low) → 4 (Critical). */
  level: 1 | 2 | 3 | 4;
}

/**
 * Personalized baseline collected during the /calibrate screen.
 * Stored in localStorage as `stress_baseline` (JSON).
 */
export interface StressBaseline {
  /** Average RMSSD (ms) collected during the calm baseline period. */
  rmssd: number;
  /** Average pose stress score [0,1] during the baseline period. */
  poseScore: number;
}

/**
 * Baseline-calibrated HRV normalization.
 *
 * Instead of assuming a universal 40 ms reference, we use the user's own
 * resting RMSSD as the anchor. This makes the score personal:
 *   score = clamp((baseline_rmssd − current_rmssd) / baseline_rmssd, 0, 1)
 *
 * When current RMSSD equals baseline → score = 0 (no stress increase).
 * When current RMSSD is 0            → score = 1 (maximum stress).
 *
 * @param rmssd          — current HRV RMSSD value in ms
 * @param baselineRmssd  — user's resting RMSSD from calibration
 */
export function normalizeHrvWithBaseline(
  rmssd: number,
  baselineRmssd: number
): number {
  if (baselineRmssd <= 0) return normalizeHrv(rmssd); // safe fallback
  return clamp((baselineRmssd - rmssd) / baselineRmssd, 0, 1);
}

/**
 * Compute the fused stress score from three signal modalities.
 *
 * @param hrv_rmssd   — HRV RMSSD value in ms
 * @param pose_score  — postural stress score [0, 1]
 * @param self_report — self-report stress score [1, 10]
 *
 * @returns An object with the continuous `score` and ordinal `level`.
 */
export function fusedStressScore(
  hrv_rmssd: number,
  pose_score: number,
  self_report: number
): FusedStressResult {
  const nHrv = normalizeHrv(hrv_rmssd);
  const nPose = normalizePose(pose_score);
  const nSelf = normalizeSelfReport(self_report);

  const score = W_HRV * nHrv + W_POSE * nPose + W_SELF * nSelf;
  const level = scoreToLevel(score);

  return { score: Math.round(score * 10000) / 10000, level };
}

/**
 * Baseline-calibrated fusion.
 *
 * Uses the user's personal `StressBaseline` to re-anchor HRV normalization.
 * If no baseline is available, falls back to absolute normalization.
 *
 * @param hrv_rmssd   — HRV RMSSD value in ms
 * @param pose_score  — postural stress score [0, 1]
 * @param self_report — self-report stress score [1, 10]
 * @param baseline    — user's personal resting baseline (from /calibrate)
 */
export function fusedStressScoreWithBaseline(
  hrv_rmssd: number,
  pose_score: number,
  self_report: number,
  baseline: StressBaseline | null
): FusedStressResult {
  const nHrv = baseline
    ? normalizeHrvWithBaseline(hrv_rmssd, baseline.rmssd)
    : normalizeHrv(hrv_rmssd);
  const nPose = normalizePose(pose_score);
  const nSelf = normalizeSelfReport(self_report);

  const score = W_HRV * nHrv + W_POSE * nPose + W_SELF * nSelf;
  const level = scoreToLevel(score);

  return { score: Math.round(score * 10000) / 10000, level };
}

