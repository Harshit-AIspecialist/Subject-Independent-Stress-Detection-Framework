"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { enqueueSyncTask } from "@/lib/syncQueue";
import { StressBaseline } from "@/lib/stressEngine";
import { usePoseDetection } from "@/hooks/usePoseDetection";
import { useRPPG } from "@/hooks/useRPPG";

// ─── Constants ────────────────────────────────────────────────────────────────

const CALIBRATION_DURATION = 120; // 2 minutes in seconds
const SAMPLE_INTERVAL = 10;       // collect a sample every 10 s

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pad(n: number) {
  return n.toString().padStart(2, "0");
}

function formatCountdown(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${pad(m)}:${pad(s)}`;
}

function average(arr: number[]) {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

// ─── Breathing phase labels (synced with the CSS animation) ───────────────────
// One breath cycle: 4 s inhale + 6 s exhale = 10 s — soft and slow

const BREATH_CYCLE = 10; // seconds

function useBreathPhase() {
  const [phase, setPhase] = useState<"Breathe in" | "Breathe out">("Breathe in");
  useEffect(() => {
    let elapsed = 0;
    const id = setInterval(() => {
      elapsed = (elapsed + 1) % BREATH_CYCLE;
      setPhase(elapsed < 4 ? "Breathe in" : "Breathe out");
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return phase;
}

// ─── Messages that cycle gently during calibration ────────────────────────────

const MESSAGES = [
  "Sit comfortably and breathe naturally",
  "Let your shoulders drop and relax",
  "No need to do anything — just be still",
  "Your baseline will be ready soon",
  "Keep breathing slowly and evenly",
];

function useCyclingMessage() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setIdx((i) => (i + 1) % MESSAGES.length), 6000);
    return () => clearInterval(id);
  }, []);
  return MESSAGES[idx];
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function CalibratePage() {
  const router = useRouter();
  const [calibrationStarted, setCalibrationStarted] = useState(false);

  // Session guard
  const [sessionId, setSessionId] = useState<string | null>(null);
  useEffect(() => {
    const sid = localStorage.getItem("stress_session_id");
    if (!sid) { router.replace("/"); return; }
    setSessionId(sid);
  }, [router]);

  // Countdown
  const [secondsLeft, setSecondsLeft] = useState(CALIBRATION_DURATION);
  const [isComplete, setIsComplete] = useState(false);

  // Sample accumulators
  const rmssds = useRef<number[]>([]);
  const poseScores = useRef<number[]>([]);
  const nextSampleRef = useRef<number>(CALIBRATION_DURATION - SAMPLE_INTERVAL);
  const isCompleteRef = useRef(false);

  // Hooks (silent — no UI output)
  const { videoRef: poseVideoRef, features: pose } = usePoseDetection({
    enabled: calibrationStarted,
  });
  const rppg = useRPPG({
    externalVideoRef: poseVideoRef,
    enabled: calibrationStarted,
  });

  // UI helpers
  const breathPhase = useBreathPhase();
  const message = useCyclingMessage();

  // Progress [0–1]
  const progress = (CALIBRATION_DURATION - secondsLeft) / CALIBRATION_DURATION;

  // ── Sample collector ────────────────────────────────────────────────────────
  const collectSample = useCallback(() => {
    const rmssd = rppg.reading?.rmssd;
    const poseScore = pose.poseStressScore;

    // Only collect rPPG when it has a valid reading
    if (rmssd != null && rmssd > 0) rmssds.current.push(rmssd);
    if (poseScore > 0) poseScores.current.push(poseScore);
  }, [rppg.reading, pose.poseStressScore]);

  // ── Main countdown loop ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!sessionId || !calibrationStarted) return;

    const id = setInterval(() => {
      setSecondsLeft((prev) => {
        const next = prev - 1;

        // Collect sample at each interval tick
        if (next === nextSampleRef.current) {
          nextSampleRef.current -= SAMPLE_INTERVAL;
          collectSample();
        }

        if (next <= 0 && !isCompleteRef.current) {
          isCompleteRef.current = true;
          clearInterval(id);
          setIsComplete(true);
        }

        return Math.max(0, next);
      });
    }, 1000);

    return () => clearInterval(id);
  }, [sessionId, calibrationStarted, collectSample]);

  // ── Finalise baseline when complete ────────────────────────────────────────
  useEffect(() => {
    if (!isComplete || !sessionId) return;

    const finish = async () => {
      // Force a final sample
      const rmssd = rppg.reading?.rmssd;
      if (rmssd != null && rmssd > 0) rmssds.current.push(rmssd);
      if (pose.poseStressScore > 0) poseScores.current.push(pose.poseStressScore);

      // Compute averages; use sensible defaults if no rPPG data yet
      const avgRmssd = rmssds.current.length > 0 ? average(rmssds.current) : 40;
      const avgPose = poseScores.current.length > 0 ? average(poseScores.current) : 0.2;

      // Persist baseline to localStorage (used by session page for calibrated scoring)
      const baseline: StressBaseline = { rmssd: avgRmssd, poseScore: avgPose };
      localStorage.setItem("stress_baseline", JSON.stringify(baseline));

      // Write back to Supabase sessions table
      const payload = {
        baseline_hrv: avgRmssd,
        baseline_pose_score: avgPose,
      };

      if (isSupabaseConfigured) {
        const { error } = await supabase
          .from("sessions")
          .update(payload)
          .eq("id", sessionId);

        if (error) {
          enqueueSyncTask({
            table: "sessions",
            operation: "update",
            payload,
            match: { id: sessionId },
          });
        }
      } else {
        enqueueSyncTask({
          table: "sessions",
          operation: "update",
          payload,
          match: { id: sessionId },
        });
      }

      // Short celebration pause then redirect
      await new Promise((r) => setTimeout(r, 1800));
      router.push("/session");
    };

    finish();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isComplete, sessionId]);

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="relative flex flex-col items-center justify-center min-h-screen bg-gray-950 text-white overflow-hidden select-none">
      {/* ── Background atmosphere ──────────────────────────────────────────── */}
      <div
        className="absolute inset-0 pointer-events-none"
        aria-hidden
      >
        {/* Slow-moving ambient gradients */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(99,102,241,0.12) 0%, transparent 70%)",
            animation: "ambient-drift 12s ease-in-out infinite alternate",
          }}
        />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(139,92,246,0.08) 0%, transparent 70%)",
            animation: "ambient-drift 16s ease-in-out infinite alternate-reverse",
          }}
        />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(56,189,248,0.06) 0%, transparent 70%)",
            animation: "ambient-drift 20s ease-in-out infinite alternate",
          }}
        />
      </div>

      {/* ── Main content ───────────────────────────────────────────────────── */}
      <div className="relative z-10 flex flex-col items-center gap-10 px-6 max-w-md text-center">

        {/* Heading */}
        <div className="space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-indigo-400/70">
            {isComplete ? "Calibration complete" : "Baseline calibration"}
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold text-white/90 leading-snug">
            {isComplete
              ? "You're all set"
              : calibrationStarted
              ? "Setting your baseline"
              : "Ready when you are"}
          </h1>
          <p className="text-sm text-gray-400 leading-relaxed max-w-xs mx-auto">
            {isComplete
              ? "Your personal baseline has been recorded. Starting your session now…"
              : calibrationStarted
              ? "Please sit still and breathe normally"
              : "Camera and HRV processing are paused until you begin."}
          </p>
        </div>

        {/* ── Pulsing orb ─────────────────────────────────────────────────── */}
        <div className="relative flex items-center justify-center" style={{ width: 200, height: 200 }} aria-hidden>
          {/* Outermost slow ring */}
          <div className="absolute rounded-full"
            style={{
              width: 200, height: 200,
              background: "radial-gradient(circle, rgba(99,102,241,0.06) 0%, transparent 70%)",
              animation: isComplete
                ? "orb-complete 1s ease-out forwards"
                : "orb-outer 10s ease-in-out infinite",
            }}
          />
          {/* Mid ring */}
          <div className="absolute rounded-full"
            style={{
              width: 150, height: 150,
              background: "radial-gradient(circle, rgba(99,102,241,0.10) 0%, transparent 70%)",
              animation: isComplete
                ? "orb-complete 1s ease-out forwards"
                : "orb-mid 10s ease-in-out infinite",
            }}
          />
          {/* Inner glowing core */}
          <div className="relative rounded-full flex items-center justify-center"
            style={{
              width: 96, height: 96,
              background: "radial-gradient(circle, rgba(139,92,246,0.35) 0%, rgba(99,102,241,0.15) 60%, transparent 100%)",
              border: "1px solid rgba(139,92,246,0.3)",
              animation: isComplete
                ? "orb-complete 1s ease-out forwards"
                : "orb-core 10s ease-in-out infinite",
              boxShadow: "0 0 40px rgba(99,102,241,0.15), inset 0 0 20px rgba(139,92,246,0.1)",
            }}
          >
            {/* Countdown */}
            {!isComplete && (
              <span className="text-2xl font-light text-white/60 tabular-nums tracking-tight">
                {calibrationStarted ? formatCountdown(secondsLeft) : "Start"}
              </span>
            )}
            {isComplete && (
              <span className="text-3xl">✓</span>
            )}
          </div>
        </div>

        {/* Breath phase label */}
        {!isComplete && (
          <p
            className="text-base font-medium transition-all duration-1000 ease-in-out"
            style={{
              color: breathPhase === "Breathe in"
                ? "rgba(165,180,252,0.9)"
                : "rgba(196,181,253,0.6)",
            }}
          >
            {breathPhase}
          </p>
        )}

        {!calibrationStarted && !isComplete && (
          <button
            onClick={() => setCalibrationStarted(true)}
            className="px-5 py-3 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-bold transition-colors"
          >
            Start baseline calibration
          </button>
        )}

        {/* Cycling calm message */}
        {calibrationStarted && !isComplete && (
          <p
            key={message}
            className="text-sm text-gray-500 italic transition-all duration-700 ease-in-out"
            style={{ animation: "msg-fade 6s ease-in-out infinite" }}
          >
            {message}
          </p>
        )}

        {/* ── Progress bar ────────────────────────────────────────────────── */}
        <div className="w-full max-w-xs space-y-2">
          <div className="h-[2px] w-full bg-gray-800 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-1000 ease-linear"
              style={{
                width: `${isComplete ? 100 : progress * 100}%`,
                background: isComplete
                  ? "linear-gradient(to right, #10b981, #34d399)"
                  : "linear-gradient(to right, #6366f1, #8b5cf6, #a78bfa)",
              }}
            />
          </div>
          {calibrationStarted && !isComplete && (
            <p className="text-[10px] text-gray-600 text-center tabular-nums">
              {Math.round(progress * 100)}% · {formatCountdown(secondsLeft)} remaining
            </p>
          )}
        </div>

        {/* Tip at the very bottom */}
        {calibrationStarted && !isComplete && (
          <p className="text-[11px] text-gray-700 mt-2 max-w-[260px] leading-relaxed">
            This screen silently measures your resting HRV and posture so stress monitoring is personalised for you.
          </p>
        )}
      </div>

      {/* Hidden video for hooks (camera is running silently) */}
      <video
        ref={poseVideoRef}
        className="sr-only"
        playsInline
        muted
        aria-hidden
      />

      {/* ── Keyframes ──────────────────────────────────────────────────────── */}
      <style>{`
        /* Slow ambient background drift */
        @keyframes ambient-drift {
          from { transform: translate(-50%, -50%) scale(1);    }
          to   { transform: translate(-50%, -50%) scale(1.15); }
        }

        /* 10 s breathing orb — 4 s expand (inhale), 6 s contract (exhale) */
        @keyframes orb-outer {
          0%   { transform: scale(0.80); opacity: 0.4; }
          40%  { transform: scale(1.10); opacity: 0.7; }  /* peak at 4 s */
          100% { transform: scale(0.80); opacity: 0.4; }
        }
        @keyframes orb-mid {
          0%   { transform: scale(0.75); opacity: 0.55; }
          40%  { transform: scale(1.05); opacity: 0.85; }
          100% { transform: scale(0.75); opacity: 0.55; }
        }
        @keyframes orb-core {
          0%   { transform: scale(0.88); }
          40%  { transform: scale(1.06); }
          100% { transform: scale(0.88); }
        }

        /* Completion flash */
        @keyframes orb-complete {
          0%   { transform: scale(1);    opacity: 1; }
          50%  { transform: scale(1.25); opacity: 0.8; }
          100% { transform: scale(1.1);  opacity: 1; }
        }

        /* Message cross-fade */
        @keyframes msg-fade {
          0%,100% { opacity: 0.5; }
          20%, 80% { opacity: 1;   }
        }
      `}</style>
    </div>
  );
}
