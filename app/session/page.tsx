"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { enqueueSyncTask } from "@/lib/syncQueue";
import { fusedStressScoreWithBaseline, StressBaseline } from "@/lib/stressEngine";
import { useBluetoothHeartRate } from "@/hooks/useBluetoothHeartRate";
import { usePoseDetection, PoseCamera } from "@/hooks/usePoseDetection";
import { useRPPG, HRVIndicator } from "@/hooks/useRPPG";
import { InterventionPanel } from "@/components/InterventionPanel";

// ─── Types ────────────────────────────────────────────────────────────────────

const STRESS_META: Record<
  1 | 2 | 3 | 4,
  { label: string; color: string; bg: string; ring: string }
> = {
  1: {
    label: "Calm",
    color: "text-emerald-400",
    bg: "bg-emerald-500/10",
    ring: "ring-emerald-500/30",
  },
  2: {
    label: "Mild stress",
    color: "text-yellow-400",
    bg: "bg-yellow-500/10",
    ring: "ring-yellow-500/30",
  },
  3: {
    label: "Moderate stress",
    color: "text-orange-400",
    bg: "bg-orange-500/10",
    ring: "ring-orange-500/30",
  },
  4: {
    label: "High stress",
    color: "text-rose-500",
    bg: "bg-rose-500/10",
    ring: "ring-rose-500/30",
  },
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function SignalBar({
  label,
  value,
  colorClass,
}: {
  label: string;
  value: number;
  colorClass: string;
}) {
  const pct = Math.round(value * 100);
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between items-center">
        <span className="text-[11px] text-gray-400 font-medium">{label}</span>
        <span className="text-[11px] font-semibold text-gray-300">{pct}%</span>
      </div>
      <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function formatTimer(seconds: number) {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function BluetoothHeartRatePanel({
  sensor,
  isActive,
}: {
  sensor: ReturnType<typeof useBluetoothHeartRate>;
  isActive: boolean;
}) {
  const { status, reading, errorMessage } = sensor;
  const connected = status === "connected";

  return (
    <div className="mt-5 rounded-2xl border border-gray-800 bg-gray-950/50 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
            External HR Sensor
          </p>
          <p className="text-xs text-gray-400 mt-1">
            {sensor.isSupported
              ? connected
                ? sensor.deviceName ?? "Heart rate sensor"
                : "Bluetooth Heart Rate Service"
              : "Not supported in this browser"}
          </p>
        </div>

        {connected ? (
          <button
            onClick={sensor.disconnect}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
          >
            Disconnect
          </button>
        ) : (
          <button
            onClick={sensor.connect}
            disabled={!sensor.isSupported || status === "connecting"}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {status === "connecting" ? "Connecting..." : "Connect sensor"}
          </button>
        )}
      </div>

      {reading && (
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-gray-900 border border-gray-800 p-3">
            <p className="text-[10px] text-gray-500 font-medium">BPM</p>
            <p className="text-lg font-bold text-white tabular-nums">
              {Math.round(reading.heartRate)}
            </p>
          </div>
          <div className="rounded-xl bg-gray-900 border border-gray-800 p-3">
            <p className="text-[10px] text-gray-500 font-medium">RMSSD</p>
            <p className="text-lg font-bold text-white tabular-nums">
              {reading.rmssd == null ? "--" : `${reading.rmssd.toFixed(0)} ms`}
            </p>
          </div>
          <div className="rounded-xl bg-gray-900 border border-gray-800 p-3">
            <p className="text-[10px] text-gray-500 font-medium">RR Count</p>
            <p className="text-lg font-bold text-white tabular-nums">
              {reading.rrIntervalCount}
            </p>
          </div>
        </div>
      )}

      {connected && reading?.rmssd == null && (
        <p className="text-[11px] text-yellow-500 leading-relaxed">
          Sensor connected. Waiting for RR intervals so RMSSD/HRV can be
          calculated. Some heart-rate sensors only send BPM.
        </p>
      )}

      {isActive && (
        <p className="text-[11px] text-emerald-400 font-medium">
          Sensor HRV is driving the fused stress score.
        </p>
      )}

      {errorMessage && (
        <p className="text-[11px] text-rose-400 leading-relaxed">
          {errorMessage}
        </p>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function SessionPage() {
  const router = useRouter();

  // ── Session meta ────────────────────────────────────────────────────────────
  const [userName, setUserName] = useState<string>("User");
  const [sessionId] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : localStorage.getItem("stress_session_id")
  );
  const [timerSeconds, setTimerSeconds] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Self-report slider ──────────────────────────────────────────────────────
  const [selfReport, setSelfReport] = useState(5);
  const [monitoringEnabled, setMonitoringEnabled] = useState(false);

  // ── Stress state ────────────────────────────────────────────────────────────
  const [stressLevel, setStressLevel] = useState<1 | 2 | 3 | 4>(1);
  const [stressScore, setStressScore] = useState(0);
  const prevLevelRef = useRef<1 | 2 | 3 | 4>(1);

  // ── Intervention panel ──────────────────────────────────────────────────────
  const [showIntervention, setShowIntervention] = useState(false);
  const [lastSignalReadingId, setLastSignalReadingId] = useState("");

  // ── Hooks ────────────────────────────────────────────────────────────────────
  const bluetoothHrv = useBluetoothHeartRate();
  const bluetoothReading = bluetoothHrv.reading;
  const sensorReading =
    bluetoothReading?.rmssd != null && bluetoothReading.hrv_stress_score != null
      ? {
          heartRate: bluetoothReading.heartRate,
          rmssd: bluetoothReading.rmssd,
          lf_hf: bluetoothReading.lf_hf,
          hrv_stress_score: bluetoothReading.hrv_stress_score,
        }
      : null;
  const isUsingSensorHrv = sensorReading != null;
  const { videoRef: poseVideoRef, features: pose } = usePoseDetection({
    enabled: monitoringEnabled,
  });
  const rppgState = useRPPG({
    externalVideoRef: poseVideoRef,
    enabled: monitoringEnabled && !isUsingSensorHrv,
  });
  const activeHrvReading = sensorReading ?? rppgState.reading;

  // ── Baseline (written by /calibrate, read here for personalised scoring) ──────
  const [baseline] = useState<StressBaseline | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem("stress_baseline");
      return raw ? (JSON.parse(raw) as StressBaseline) : null;
    } catch {
      return null;
    }
  });

  // ── Load session from localStorage ──────────────────────────────────────────
  useEffect(() => {
    if (!sessionId) {
      router.replace("/");
      return;
    }

    if (isSupabaseConfigured) {
      // Fetch user name from session→user join
      supabase
        .from("sessions")
        .select("users(name)")
        .eq("id", sessionId)
        .single()
        .then(({ data }) => {
          const joined = data as { users: { name: string } | null } | null;
          if (joined?.users?.name) setUserName(joined.users.name);
        });
    }

    // Start timer
    timerRef.current = setInterval(
      () => setTimerSeconds((s) => s + 1),
      1000
    );
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [router, sessionId]);

  // ── Fused stress write (every 10 s after calibration) ──────────────────────
  const lastWriteRef = useRef<number>(0);

  const writeReading = useCallback(async () => {
    if (!sessionId || !activeHrvReading) return;

    const pose_score = pose.poseStressScore;
    const { score, level } = fusedStressScoreWithBaseline(
      activeHrvReading.rmssd,
      pose_score,
      selfReport,
      baseline
    );

    // Detect level escalation → show intervention
    if (level > prevLevelRef.current) {
      setShowIntervention(true);
    }
    prevLevelRef.current = level;
    setStressLevel(level);
    setStressScore(score);

    // Generate id locally
    const generatedId = typeof crypto !== "undefined" && crypto.randomUUID 
      ? crypto.randomUUID() 
      : Math.random().toString(36).substring(2, 15);

    const payload = {
      id: generatedId,
      session_id: sessionId,
      hrv_rmssd: activeHrvReading.rmssd,
      hrv_lf_hf: activeHrvReading.lf_hf,
      pose_slump_angle: pose.shoulderSlumpAngle,
      pose_head_tilt: pose.headTiltAngle,
      pose_fidget_rate: pose.fidgetRate,
      self_report_score: selfReport,
      fused_stress_score: score,
      stress_level: level,
    };

    if (isSupabaseConfigured) {
      // Write signal_reading row and capture returned id for interventions FK
      const { error } = await supabase
        .from("signal_readings")
        .insert(payload);

      if (error) {
        enqueueSyncTask({
          table: "signal_readings",
          operation: "insert",
          payload,
        });
      }
    } else {
      enqueueSyncTask({
        table: "signal_readings",
        operation: "insert",
        payload,
      });
    }

    setLastSignalReadingId(generatedId);
  }, [sessionId, activeHrvReading, pose, selfReport, baseline]);

  // Drive write loop every 10 s when not calibrating
  useEffect(() => {
    if (!isUsingSensorHrv && rppgState.isCalibrating) return;
    const id = setInterval(() => {
      lastWriteRef.current = Date.now();
      writeReading();
    }, 10_000);
    return () => clearInterval(id);
  }, [rppgState.isCalibrating, isUsingSensorHrv, writeReading]);

  // ── End session ─────────────────────────────────────────────────────────────
  const handleEndSession = async () => {
    if (sessionId) {
      const payload = { ended_at: new Date().toISOString() };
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

      localStorage.removeItem("stress_session_id");
    }
    router.push("/history");
  };

  const stressMeta = STRESS_META[stressLevel];
  const normSelf = (selfReport - 1) / 9;

  return (
    <div className="flex flex-col min-h-screen bg-gray-950 text-white relative overflow-hidden">
      {/* ── Top bar ─────────────────────────────────────────────────────────── */}
      <header className="flex items-center justify-between px-6 py-4 border-b border-gray-800/80 bg-gray-950/80 backdrop-blur-sm z-20 sticky top-0">
        <div className="flex items-center gap-4">
          {/* Recording indicator */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-red-500/10 border border-red-500/20">
            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <span className="text-xs font-semibold text-red-400 tabular-nums">
              {formatTimer(timerSeconds)}
            </span>
          </div>
          <div>
            <p className="text-[11px] text-gray-500 font-medium">Monitoring</p>
            <p className="text-sm font-semibold text-gray-200 leading-tight">
              {userName}
            </p>
          </div>
        </div>

        <button
          onClick={handleEndSession}
          className="px-5 py-2 rounded-xl text-sm font-semibold bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white border border-gray-700 transition-all active:scale-95"
        >
          End Session
        </button>
      </header>

      {/* ── Body ────────────────────────────────────────────────────────────── */}
      <main className="flex-1 flex flex-col lg:flex-row gap-0 overflow-hidden">
        {/* ── Left: Camera (60%) ────────────────────────────────────────────── */}
        <div className="lg:w-[60%] flex flex-col">
          {monitoringEnabled ? (
            <PoseCamera
              videoRef={poseVideoRef}
              landmarks={pose.landmarks}
              className="flex-1 min-h-[320px] lg:min-h-full rounded-none"
            />
          ) : (
            <div className="flex-1 min-h-[320px] lg:min-h-full bg-black flex items-center justify-center p-6">
              <div className="max-w-sm text-center space-y-4">
                <p className="text-lg font-bold text-white">Sensors paused</p>
                <p className="text-sm text-gray-400 leading-relaxed">
                  Camera, MediaPipe pose detection, and webcam HRV stay off
                  until you start them. This keeps dev mode light on your Mac.
                </p>
                <button
                  onClick={() => setMonitoringEnabled(true)}
                  className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-bold transition-colors"
                >
                  Start camera sensors
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ── Right: Metrics (40%) ─────────────────────────────────────────── */}
        <div className="lg:w-[40%] flex flex-col gap-0 border-l border-gray-800/50 overflow-y-auto">
          {/* HRV Section */}
          <section className="p-6 border-b border-gray-800/50">
            <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-4">
              Heart Rate Variability
            </p>
            <div className="mb-4 inline-flex items-center gap-2 rounded-full bg-gray-900 border border-gray-800 px-3 py-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isUsingSensorHrv ? "bg-emerald-400" : "bg-indigo-400"
                }`}
              />
              <span className="text-[11px] text-gray-400 font-medium">
                Source: {isUsingSensorHrv ? "Bluetooth sensor" : "Webcam rPPG"}
              </span>
            </div>
            {monitoringEnabled ? (
              <HRVIndicator state={rppgState} className="items-start" />
            ) : (
              <div className="rounded-2xl border border-gray-800 bg-gray-950/50 p-4 text-sm text-gray-400">
                Webcam HRV is paused. Use the camera start button, or connect a
                Bluetooth sensor below.
              </div>
            )}
            <BluetoothHeartRatePanel
              sensor={bluetoothHrv}
              isActive={isUsingSensorHrv}
            />
          </section>

          {/* Stress Level Badge */}
          <section className="p-6 border-b border-gray-800/50">
            <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-4">
              Fused Stress Level
            </p>
            <div
              className={`flex items-center gap-4 p-4 rounded-2xl ring-1 transition-all duration-700 ${stressMeta.bg} ${stressMeta.ring}`}
            >
              <div
                className={`text-5xl font-black tabular-nums leading-none transition-colors duration-700 ${stressMeta.color}`}
              >
                {stressLevel}
              </div>
              <div>
                <p
                  className={`text-lg font-bold transition-colors duration-700 ${stressMeta.color}`}
                >
                  {stressMeta.label}
                </p>
                <p className="text-[11px] text-gray-500 mt-0.5">
                  Score: {(stressScore * 100).toFixed(0)}%
                </p>
              </div>
            </div>
          </section>

          {/* Signal bars */}
          <section className="p-6 border-b border-gray-800/50 space-y-4">
            <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
              Signal Breakdown
            </p>
            <SignalBar
              label="HRV Score"
              value={activeHrvReading?.hrv_stress_score ?? 0}
              colorClass="bg-indigo-500"
            />
            <SignalBar
              label="Pose Score"
              value={pose.poseStressScore}
              colorClass="bg-purple-500"
            />
            <SignalBar
              label="Self-Report"
              value={normSelf}
              colorClass="bg-pink-500"
            />
          </section>

          {/* Self-report slider */}
          <section className="p-6">
            <div className="flex justify-between items-center mb-3">
              <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                How stressed do you feel?
              </p>
              <span className="text-lg font-bold text-white tabular-nums">
                {selfReport}
                <span className="text-xs text-gray-500 font-normal"> / 10</span>
              </span>
            </div>
            <input
              type="range"
              min="1"
              max="10"
              value={selfReport}
              onChange={(e) => setSelfReport(Number(e.target.value))}
              className="w-full h-2 rounded-full appearance-none cursor-pointer outline-none
                         [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5
                         [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:bg-white
                         [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:shadow-md
                         [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-gray-900
                         [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:h-5
                         [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:rounded-full
                         [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-gray-900"
              style={{
                background: `linear-gradient(to right, #10b981 0%, #eab308 50%, #f43f5e 100%)`,
              }}
            />
            <div className="flex justify-between mt-1.5">
              <span className="text-[10px] text-gray-600">Calm</span>
              <span className="text-[10px] text-gray-600">Overwhelmed</span>
            </div>
          </section>
        </div>
      </main>

      {/* ── Intervention panel (slide-in overlay) ───────────────────────────── */}
      <InterventionPanel
        stressLevel={stressLevel}
        sessionId={sessionId ?? ""}
        signalReadingId={lastSignalReadingId}
        show={showIntervention}
        onClose={() => setShowIntervention(false)}
      />
    </div>
  );
}
