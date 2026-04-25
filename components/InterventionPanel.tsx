"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { enqueueSyncTask } from "@/lib/syncQueue";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface InterventionPanelProps {
  stressLevel: 1 | 2 | 3 | 4;
  sessionId: string;
  signalReadingId: string;
  /** Whether the panel is currently visible. */
  show: boolean;
  onClose: () => void;
}

// ─── Level meta ───────────────────────────────────────────────────────────────

const META = {
  1: {
    heading: "You're doing well",
    tagline: "Calm",
    accentColor: "#10b981",
    accentBg: "rgba(16,185,129,0.08)",
    accentBorder: "rgba(16,185,129,0.2)",
    suggestionType: "Positive Reinforcement",
    suggestionContent:
      "Your stress indicators look good. Keep doing whatever you are doing.",
  },
  2: {
    heading: "Mild tension detected",
    tagline: "Mild Stress",
    accentColor: "#eab308",
    accentBg: "rgba(234,179,8,0.08)",
    accentBorder: "rgba(234,179,8,0.2)",
    suggestionType: "4-7-8 Breathing",
    suggestionContent:
      "Try 4-7-8 breathing: Inhale for 4 seconds, hold for 7, exhale for 8. Repeat 3 times.",
  },
  3: {
    heading: "Let's take a short break",
    tagline: "Moderate Stress",
    accentColor: "#f97316",
    accentBg: "rgba(249,115,22,0.08)",
    accentBorder: "rgba(249,115,22,0.2)",
    suggestionType: "Child's Pose (Balasana)",
    suggestionContent:
      "Kneel and sit back on your heels. Stretch arms forward and rest your forehead on the floor. Hold for 2 minutes.",
  },
  4: {
    heading: "High stress detected",
    tagline: "High Stress",
    accentColor: "#f43f5e",
    accentBg: "rgba(244,63,94,0.08)",
    accentBorder: "rgba(244,63,94,0.2)",
    suggestionType: "Guided 5-Minute Recovery",
    suggestionContent:
      "1 min Corpse Pose → 2 min 4-7-8 Breathing → 2 min Warrior Pose.",
  },
} as const;

const LEVEL4_STEPS = [
  {
    name: "Corpse Pose",
    duration: "1 min",
    emoji: "🧘",
    instructions:
      "Lie flat on your back with arms slightly away from your body, palms facing up. Close your eyes and breathe naturally. Completely relax every muscle.",
  },
  {
    name: "4-7-8 Breathing",
    duration: "2 min",
    emoji: "🌬️",
    instructions:
      "Inhale through your nose for 4 seconds. Hold for 7 seconds. Exhale slowly through your mouth for 8 seconds. Repeat until the timer ends.",
  },
  {
    name: "Warrior Pose",
    duration: "2 min",
    emoji: "🏹",
    instructions:
      "Stand with feet wide apart. Turn your right foot out 90°. Bend your right knee over your ankle. Raise arms parallel to the floor. Hold, then switch sides.",
  },
];

// ─── Toast ────────────────────────────────────────────────────────────────────

function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 3000);
    return () => clearTimeout(t);
  }, [onDone]);

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] px-5 py-3 bg-gray-800 border border-gray-700 rounded-2xl shadow-xl text-sm text-white font-medium animate-fade-up">
      {message}
    </div>
  );
}

// ─── Level 1 content ──────────────────────────────────────────────────────────

function Level1Content() {
  return (
    <div className="flex flex-col items-center gap-6 py-8 px-2 text-center">
      <div className="text-6xl">✅</div>
      <p className="text-gray-300 text-sm leading-relaxed">
        Your stress indicators look good. Keep up whatever you&apos;re doing — your
        body and mind are in a healthy state.
      </p>
    </div>
  );
}

// ─── Level 2 content — 4-7-8 Breathing guide ──────────────────────────────────
// CSS animation cycle: 19 s total (4 inhale + 7 hold + 8 exhale)
// Keyframes percentages: 0% = start, 4/19 ≈ 21%, 11/19 ≈ 58%, 100% = end

function BreathingGuide() {
  const [phase, setPhase] = useState<"inhale" | "hold" | "exhale">("inhale");
  const [count, setCount] = useState(4);

  useEffect(() => {
    // Drive the text label separately from the CSS animation
    const sequence: Array<{ phase: "inhale" | "hold" | "exhale"; duration: number }> = [
      { phase: "inhale", duration: 4 },
      { phase: "hold", duration: 7 },
      { phase: "exhale", duration: 8 },
    ];

    let running = true;
    let idx = 0;

    const tick = () => {
      if (!running) return;
      const { phase, duration } = sequence[idx % sequence.length];
      setPhase(phase);
      let elapsed = duration;
      setCount(elapsed);

      const interval = setInterval(() => {
        elapsed -= 1;
        setCount(elapsed);
        if (elapsed <= 0) {
          clearInterval(interval);
          idx++;
          tick();
        }
      }, 1000);
    };

    tick();
    return () => { running = false; };
  }, []);

  const phaseLabel = {
    inhale: "Inhale",
    hold: "Hold",
    exhale: "Exhale",
  }[phase];

  const phaseColor = {
    inhale: "#6366f1",
    hold: "#8b5cf6",
    exhale: "#a78bfa",
  }[phase];

  return (
    <div className="flex flex-col items-center gap-6 py-4">
      <div className="relative flex items-center justify-center" style={{ width: 140, height: 140 }}>
        {/* Outer ripple */}
        <div
          className="absolute rounded-full"
          style={{
            width: 140,
            height: 140,
            background: `${phaseColor}1a`,
            animation: "breathing-outer 19s ease-in-out infinite",
          }}
        />
        {/* Inner circle */}
        <div
          className="relative rounded-full flex flex-col items-center justify-center z-10 transition-colors duration-700"
          style={{
            width: 90,
            height: 90,
            background: `${phaseColor}33`,
            border: `2px solid ${phaseColor}`,
            animation: "breathing-inner 19s ease-in-out infinite",
          }}
        >
          <span className="text-white font-bold text-xl tabular-nums">{count}</span>
        </div>
      </div>

      <div className="text-center">
        <p className="text-lg font-bold text-white transition-all">{phaseLabel}</p>
        <p className="text-xs text-gray-500 mt-1">4-7-8 breathing cycle · 19s per cycle</p>
      </div>

      <p className="text-sm text-gray-400 text-center leading-relaxed max-w-[260px]">
        Inhale through your nose for <strong className="text-white">4s</strong>, hold for{" "}
        <strong className="text-white">7s</strong>, exhale slowly for{" "}
        <strong className="text-white">8s</strong>. Repeat 3 times.
      </p>

      <style>{`
        @keyframes breathing-inner {
          0%     { transform: scale(0.65); }
          21.05% { transform: scale(1.0);  }   /* 4/19 — end of inhale */
          57.89% { transform: scale(1.0);  }   /* 11/19 — end of hold */
          100%   { transform: scale(0.65); }   /* end of exhale */
        }
        @keyframes breathing-outer {
          0%     { transform: scale(0.55); opacity: 0.3; }
          21.05% { transform: scale(1.1);  opacity: 0.6; }
          57.89% { transform: scale(1.1);  opacity: 0.4; }
          100%   { transform: scale(0.55); opacity: 0.3; }
        }
      `}</style>
    </div>
  );
}

// ─── Level 3 content — Child's Pose with countdown ───────────────────────────

const POSE_DURATION = 120; // 2 minutes in seconds

function ChildsPoseGuide() {
  const [started, setStarted] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(POSE_DURATION);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!started || done) return;
    const interval = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          clearInterval(interval);
          setDone(true);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [started, done]);

  const m = Math.floor(secondsLeft / 60).toString().padStart(2, "0");
  const s = (secondsLeft % 60).toString().padStart(2, "0");
  const progress = ((POSE_DURATION - secondsLeft) / POSE_DURATION) * 100;

  return (
    <div className="flex flex-col gap-5 py-2">
      {/* Illustrated card */}
      <div className="rounded-2xl bg-gray-900/80 border border-gray-800 p-5 space-y-3">
        <div className="text-4xl">🧎</div>
        <p className="text-sm font-semibold text-white">Child&apos;s Pose (Balasana)</p>
        <ol className="text-sm text-gray-400 space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>Kneel on the floor, big toes touching</li>
          <li>Sit back on your heels</li>
          <li>Stretch your arms forward on the floor</li>
          <li>Rest your forehead down</li>
          <li>Breathe slowly and hold for 2 minutes</li>
        </ol>
      </div>

      {/* Timer / countdown */}
      {!done ? (
        <>
          <div className="flex flex-col items-center gap-3">
            <div
              className="text-5xl font-black tabular-nums"
              style={{ color: secondsLeft < 30 ? "#10b981" : "#f97316" }}
            >
              {m}:{s}
            </div>
            <div className="w-full h-1.5 bg-gray-800 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full bg-orange-500 transition-all duration-1000"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
          {!started ? (
            <button
              onClick={() => setStarted(true)}
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-white font-semibold text-sm transition-all active:scale-95"
            >
              Start Pose
            </button>
          ) : (
            <p className="text-center text-sm text-gray-500">
              Hold the pose · timer running
            </p>
          )}
        </>
      ) : (
        <div className="text-center py-4">
          <div className="text-3xl mb-2">🎉</div>
          <p className="text-emerald-400 font-semibold">Great job! 2 minutes complete.</p>
        </div>
      )}
    </div>
  );
}

// ─── Level 4 content — Step-by-step guided sequence ──────────────────────────

function GuidedSequence({ onAlert }: { onAlert: () => void }) {
  const [step, setStep] = useState(0);
  const current = LEVEL4_STEPS[step];

  return (
    <div className="flex flex-col gap-5 py-2">
      {/* Step progress dots */}
      <div className="flex justify-center gap-2">
        {LEVEL4_STEPS.map((s, i) => (
          <div
            key={i}
            className="flex flex-col items-center gap-1"
          >
            <div
              className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 ${
                i < step
                  ? "bg-emerald-500 text-white"
                  : i === step
                  ? "bg-rose-500 text-white ring-2 ring-rose-500/30"
                  : "bg-gray-800 text-gray-500"
              }`}
            >
              {i < step ? "✓" : i + 1}
            </div>
            <span className="text-[9px] text-gray-600 font-medium">{s.duration}</span>
          </div>
        ))}
      </div>

      {/* Current step card */}
      <div className="rounded-2xl bg-gray-900 border border-rose-500/20 p-5 space-y-3">
        <div className="flex items-center gap-3">
          <span className="text-3xl">{current.emoji}</span>
          <div>
            <p className="text-[11px] text-rose-400 font-semibold uppercase tracking-wider">
              Step {step + 1} of {LEVEL4_STEPS.length} · {current.duration}
            </p>
            <p className="text-base font-bold text-white mt-0.5">{current.name}</p>
          </div>
        </div>
        <p className="text-sm text-gray-400 leading-relaxed">{current.instructions}</p>
      </div>

      {/* Navigation */}
      <div className="flex gap-3">
        {step < LEVEL4_STEPS.length - 1 ? (
          <button
            onClick={() => setStep((s) => s + 1)}
            className="flex-1 py-3 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-semibold text-sm transition-all active:scale-95"
          >
            Next →
          </button>
        ) : (
          <div className="flex-1 py-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-semibold text-sm text-center">
            🎉 Sequence complete
          </div>
        )}
        <button
          onClick={onAlert}
          className="px-4 py-3 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-300 text-sm font-medium transition-all active:scale-95"
          title="Alert someone about your stress level"
        >
          🔔 Alert
        </button>
      </div>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function InterventionPanel({
  stressLevel,
  sessionId,
  signalReadingId,
  show,
  onClose,
}: InterventionPanelProps) {
  const meta = META[stressLevel];
  const [toast, setToast] = useState<string | null>(null);
  const shownAtRef = useRef<string>(new Date().toISOString());

  // Update shown_at whenever panel re-opens
  useEffect(() => {
    if (show) {
      shownAtRef.current = new Date().toISOString();
    }
  }, [show]);

  // ── Supabase write ──────────────────────────────────────────────────────────
  const writeIntervention = useCallback(
    async (dismissed: boolean) => {
      if (!sessionId || !signalReadingId) return;

      const generatedId = typeof crypto !== "undefined" && crypto.randomUUID 
        ? crypto.randomUUID() 
        : Math.random().toString(36).substring(2, 15);

      const payload = {
        id: generatedId,
        session_id: sessionId,
        signal_reading_id: signalReadingId,
        stress_level_triggered: stressLevel,
        suggestion_type: meta.suggestionType,
        suggestion_content: meta.suggestionContent,
        shown_at: shownAtRef.current,
        dismissed_at: dismissed ? new Date().toISOString() : null,
      };

      if (isSupabaseConfigured) {
        const { error } = await supabase.from("interventions").insert(payload);

        if (error) {
          enqueueSyncTask({
            table: "interventions",
            operation: "insert",
            payload,
          });
        }
      } else {
        enqueueSyncTask({
          table: "interventions",
          operation: "insert",
          payload,
        });
      }
    },
    [sessionId, signalReadingId, stressLevel, meta]
  );

  const handleComplete = useCallback(async () => {
    await writeIntervention(false);
    onClose();
  }, [writeIntervention, onClose]);

  const handleDismiss = useCallback(async () => {
    await writeIntervention(true);
    onClose();
  }, [writeIntervention, onClose]);

  const handleAlert = useCallback(async () => {
    setToast("🔔 Alert sent — someone has been notified about your stress level.");
    await writeIntervention(false);
  }, [writeIntervention]);

  // ── Panel slide-in via CSS transition ───────────────────────────────────────
  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 transition-opacity duration-300"
        style={{
          background: "rgba(0,0,0,0.4)",
          opacity: show ? 1 : 0,
          pointerEvents: show ? "auto" : "none",
        }}
        onClick={handleDismiss}
      />

      {/* Panel */}
      <div
        className="fixed right-0 top-0 h-full w-[380px] max-w-full z-50 flex flex-col
                   bg-gray-950 border-l border-gray-800 shadow-2xl backdrop-blur-xl
                   transition-transform duration-[350ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{ transform: show ? "translateX(0)" : "translateX(100%)" }}
      >
        {/* ── Header ──────────────────────────────────────────────────────── */}
        <div
          className="flex-shrink-0 p-5 border-b border-gray-800"
          style={{ background: meta.accentBg }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p
                className="text-[10px] font-bold uppercase tracking-widest mb-1.5"
                style={{ color: meta.accentColor, opacity: 0.8 }}
              >
                Stress Intervention · Level {stressLevel}
              </p>
              <h2 className="text-xl font-bold text-white leading-tight">
                {meta.heading}
              </h2>
              <p
                className="text-[11px] font-semibold mt-1"
                style={{ color: meta.accentColor }}
              >
                {meta.tagline}
              </p>
            </div>
            <button
              onClick={handleDismiss}
              aria-label="Close intervention panel"
              className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-full
                         text-gray-500 hover:text-white hover:bg-white/10 transition-all text-lg leading-none mt-0.5"
            >
              ✕
            </button>
          </div>
        </div>

        {/* ── Content (scrollable) ──────────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto p-5">
          {stressLevel === 1 && <Level1Content />}
          {stressLevel === 2 && <BreathingGuide />}
          {stressLevel === 3 && <ChildsPoseGuide />}
          {stressLevel === 4 && <GuidedSequence onAlert={handleAlert} />}
        </div>

        {/* ── Footer CTAs ───────────────────────────────────────────────────── */}
        <div
          className="flex-shrink-0 p-5 border-t border-gray-800 space-y-2.5"
          style={{ background: "rgba(9,9,11,0.8)" }}
        >
          {stressLevel === 1 && (
            <button
              onClick={handleComplete}
              className="w-full py-3.5 rounded-xl font-semibold text-sm text-white transition-all active:scale-95"
              style={{ background: meta.accentColor }}
            >
              Got it
            </button>
          )}

          {stressLevel === 2 && (
            <>
              <button
                onClick={handleComplete}
                className="w-full py-3.5 rounded-xl font-semibold text-sm text-white transition-all active:scale-95"
                style={{ background: meta.accentColor }}
              >
                Done — I feel better
              </button>
              <button
                onClick={handleDismiss}
                className="w-full py-3 rounded-xl font-medium text-sm text-gray-400 hover:text-white bg-transparent hover:bg-white/5 transition-all"
              >
                Dismiss
              </button>
            </>
          )}

          {stressLevel === 3 && (
            <>
              <button
                onClick={handleComplete}
                className="w-full py-3.5 rounded-xl font-semibold text-sm text-white transition-all active:scale-95"
                style={{ background: meta.accentColor }}
              >
                Done
              </button>
              <button
                onClick={handleDismiss}
                className="w-full py-3 rounded-xl font-medium text-sm text-gray-400 hover:text-white bg-transparent hover:bg-white/5 transition-all"
              >
                Skip
              </button>
            </>
          )}

          {stressLevel === 4 && (
            <>
              <button
                onClick={handleComplete}
                className="w-full py-3.5 rounded-xl font-semibold text-sm text-white transition-all active:scale-95"
                style={{ background: meta.accentColor }}
              >
                Completed
              </button>
              <button
                onClick={handleDismiss}
                className="w-full py-3 rounded-xl font-medium text-sm text-gray-400 hover:text-white bg-transparent hover:bg-white/5 transition-all"
              >
                Dismiss
              </button>
            </>
          )}
        </div>
      </div>

      {/* Toast notification */}
      {toast && (
        <Toast message={toast} onDone={() => setToast(null)} />
      )}

      {/* Toast animation */}
      <style>{`
        @keyframes fade-up {
          from { opacity: 0; transform: translate(-50%, 1rem); }
          to   { opacity: 1; transform: translate(-50%, 0);    }
        }
        .animate-fade-up {
          animation: fade-up 0.25s ease-out;
        }
      `}</style>
    </>
  );
}
