"use client";

/**
 * /test — Module verification dashboard
 *
 * Verifies each UI module independently before full integration:
 *   1. stressEngine — live computation table
 *   2. InterventionPanel — all 4 levels
 *   3. HRVIndicator — mocked states
 *   4. PoseCamera — live webcam + skeleton
 *   5. rPPG / HRV sampling — live BPM estimation
 *   6. Calibration UI — 10-second demo mode
 */

import { useState } from "react";
import Link from "next/link";
import { InterventionPanel } from "@/components/InterventionPanel";
import { HRVIndicator, RPPGState, useRPPG } from "@/hooks/useRPPG";
import { usePoseDetection, PoseCamera } from "@/hooks/usePoseDetection";
import {
  fusedStressScore,
  fusedStressScoreWithBaseline,
} from "@/lib/stressEngine";

// ─── Layout helpers ───────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-800 overflow-hidden">
      <div className="px-5 py-3 bg-gray-900 border-b border-gray-800 flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-indigo-400" />
        <h2 className="text-sm font-semibold text-gray-300">{title}</h2>
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Row({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex items-center justify-between py-1.5 border-b border-gray-800/50 last:border-0">
      <span className="text-xs text-gray-500">{label}</span>
      <span className={`text-xs font-mono font-medium ${ok === undefined ? "text-gray-300" : ok ? "text-emerald-400" : "text-rose-400"}`}>
        {value}
      </span>
    </div>
  );
}

// ─── 1. StressEngine tester ───────────────────────────────────────────────────

function EngineTest() {
  const [rmssd, setRmssd] = useState(30);
  const [pose, setPose] = useState(0.4);
  const [self, setSelf] = useState(5);
  const [baseRmssd, setBaseRmssd] = useState(50);

  const abs = fusedStressScore(rmssd, pose, self);
  const cal = fusedStressScoreWithBaseline(rmssd, pose, self, { rmssd: baseRmssd, poseScore: 0.2 });
  const LEVEL_LABELS = ["", "Calm", "Mild", "Moderate", "High"];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="text-xs text-gray-500 mb-1 block">RMSSD (ms): {rmssd}</label>
          <input type="range" min={0} max={80} value={rmssd} onChange={e => setRmssd(+e.target.value)}
            className="w-full accent-indigo-500" />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Pose score: {pose.toFixed(2)}</label>
          <input type="range" min={0} max={100} value={pose*100} onChange={e => setPose(+e.target.value/100)}
            className="w-full accent-purple-500" />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Self-report: {self}</label>
          <input type="range" min={1} max={10} value={self} onChange={e => setSelf(+e.target.value)}
            className="w-full accent-pink-500" />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Baseline RMSSD: {baseRmssd}</label>
          <input type="range" min={10} max={80} value={baseRmssd} onChange={e => setBaseRmssd(+e.target.value)}
            className="w-full accent-sky-500" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 text-xs">
        <div className="rounded-xl bg-gray-900 border border-gray-800 p-4">
          <p className="text-gray-500 font-semibold mb-2 uppercase tracking-wider text-[10px]">Absolute scoring</p>
          <Row label="Score" value={abs.score.toFixed(4)} />
          <Row label="Level" value={`${abs.level} — ${LEVEL_LABELS[abs.level]}`}
            ok={abs.level <= 2} />
        </div>
        <div className="rounded-xl bg-gray-900 border border-gray-800 p-4">
          <p className="text-gray-500 font-semibold mb-2 uppercase tracking-wider text-[10px]">Baseline-calibrated</p>
          <Row label="Score" value={cal.score.toFixed(4)} />
          <Row label="Level" value={`${cal.level} — ${LEVEL_LABELS[cal.level]}`}
            ok={cal.level <= 2} />
        </div>
      </div>
    </div>
  );
}

// ─── 2. InterventionPanel tester ──────────────────────────────────────────────

function InterventionTest() {
  const [level, setLevel] = useState<1|2|3|4>(1);
  const [show, setShow] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex gap-2 flex-wrap">
        {([1,2,3,4] as const).map(l => (
          <button key={l} onClick={() => { setLevel(l); setShow(true); }}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all active:scale-95
              ${l===1?"bg-emerald-500/20 text-emerald-400 border border-emerald-500/30":
                l===2?"bg-yellow-500/20 text-yellow-400 border border-yellow-500/30":
                l===3?"bg-orange-500/20 text-orange-400 border border-orange-500/30":
                      "bg-rose-500/20 text-rose-400 border border-rose-500/30"}`}>
            Level {l}
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-600">Click a level to open the intervention panel. Verify: animation, CTAs, and dismiss work correctly.</p>
      <InterventionPanel
        stressLevel={level}
        sessionId="test-session-id"
        signalReadingId="test-reading-id"
        show={show}
        onClose={() => setShow(false)}
      />
    </div>
  );
}

// ─── 3. HRVIndicator mocked states ────────────────────────────────────────────

function HRVTest() {
  const states: { label: string; state: Omit<RPPGState, "videoRef"> }[] = [
    { label: "Calibrating (60s left)", state: { isCalibrating: true, calibrationSecondsLeft: 60, reading: null, signalQuality: "unknown", rejectionRate: 0 } },
    { label: "Calm (BPM 62, RMSSD 55)", state: { isCalibrating: false, calibrationSecondsLeft: 0, reading: { heartRate: 62, rmssd: 55, lf_hf: 1.2, hrv_stress_score: 0.15 }, signalQuality: "good", rejectionRate: 0.08 } },
    { label: "Moderate stress (BPM 85, RMSSD 22)", state: { isCalibrating: false, calibrationSecondsLeft: 0, reading: { heartRate: 85, rmssd: 22, lf_hf: 3.1, hrv_stress_score: 0.55 }, signalQuality: "good", rejectionRate: 0.12 } },
    { label: "High stress — poor signal (BPM 102, RMSSD 8)", state: { isCalibrating: false, calibrationSecondsLeft: 0, reading: { heartRate: 102, rmssd: 8, lf_hf: 6.4, hrv_stress_score: 0.88 }, signalQuality: "poor", rejectionRate: 0.45 } },
  ];

  return (
    <div className="grid grid-cols-2 gap-6">
      {states.map(({ label, state }) => (
        <div key={label} className="rounded-xl bg-gray-900 border border-gray-800 p-4">
          <p className="text-[10px] text-gray-600 mb-4 font-medium uppercase tracking-wider">{label}</p>
          <HRVIndicator
            state={{ ...state, videoRef: { current: null } } as RPPGState}
          />
        </div>
      ))}
    </div>
  );
}

// ─── 4. Live PoseCamera + usePoseDetection ────────────────────────────────────

function PoseTest() {
  const [active, setActive] = useState(false);

  return (
    <div className="space-y-4">
      {!active ? (
        <div className="flex flex-col items-center gap-4 py-8">
          <p className="text-sm text-gray-400">Starts your webcam and draws MediaPipe skeleton overlay.</p>
          <button onClick={() => setActive(true)}
            className="px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm transition-all active:scale-95">
            Start PoseCamera
          </button>
        </div>
      ) : (
        <LivePose />
      )}
    </div>
  );
}

function LivePose() {
  const { videoRef, features, modelState, errorMessage, retry } = usePoseDetection();
  return (
    <div className="space-y-4">
      <PoseCamera
        videoRef={videoRef}
        landmarks={features.landmarks}
        modelState={modelState}
        errorMessage={errorMessage}
        retry={retry}
        className="h-64 w-full"
      />
      <div className="grid grid-cols-2 gap-3 text-xs">
        <Row label="Model state" value={modelState} ok={modelState === "ready"} />
        <Row label="Landmarks detected" value={features.landmarks ? `${features.landmarks.length} pts` : "none"} ok={!!features.landmarks} />
        <Row label="Slump angle (°)" value={features.shoulderSlumpAngle.toFixed(2)} />
        <Row label="Head tilt score" value={features.headTiltAngle.toFixed(3)} />
        <Row label="Fidget rate" value={features.fidgetRate.toFixed(3)} />
        <Row label="Pose stress score" value={features.poseStressScore.toFixed(3)} ok={features.poseStressScore < 0.5} />
      </div>
    </div>
  );
}

// ─── 5. Live rPPG / HRVIndicator (shares PoseCamera stream) ───────────────────

function RPPGTest() {
  const [active, setActive] = useState(false);
  return (
    <div className="space-y-4">
      {!active ? (
        <div className="flex flex-col items-center gap-4 py-8">
          <p className="text-sm text-gray-400 text-center max-w-sm">
            Starts webcam, samples the green channel from your face, and estimates heart rate via rPPG.
            <br/><span className="text-yellow-500 font-medium">Requires 60s calibration before readings appear.</span>
          </p>
          <button onClick={() => setActive(true)}
            className="px-6 py-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold text-sm transition-all active:scale-95">
            Start rPPG
          </button>
        </div>
      ) : <LiveRPPG />}
    </div>
  );
}

function LiveRPPG() {
  const { videoRef: poseRef, features, modelState, errorMessage, retry } = usePoseDetection();
  const rppg = useRPPG({ externalVideoRef: poseRef });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <PoseCamera
          videoRef={poseRef}
          landmarks={features.landmarks}
          modelState={modelState}
          errorMessage={errorMessage}
          retry={retry}
          className="h-48 w-full"
        />
        <div className="flex items-center justify-center">
          <HRVIndicator state={rppg} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 text-xs">
        <Row label="Calibrating" value={rppg.isCalibrating ? `Yes (${rppg.calibrationSecondsLeft}s left)` : "No"} ok={!rppg.isCalibrating} />
        <Row label="Signal quality" value={rppg.signalQuality} ok={rppg.signalQuality === "good"} />
        <Row label="Rejection rate" value={`${Math.round(rppg.rejectionRate * 100)}%`} ok={rppg.rejectionRate <= 0.3} />
        <Row label="Heart rate" value={rppg.reading ? `${Math.round(rppg.reading.heartRate)} BPM` : "—"} ok={!!rppg.reading} />
        <Row label="RMSSD" value={rppg.reading ? `${rppg.reading.rmssd.toFixed(1)} ms` : "—"} />
        <Row label="LF/HF ratio" value={rppg.reading ? rppg.reading.lf_hf.toFixed(2) : "—"} />
        <Row label="HRV stress score" value={rppg.reading ? rppg.reading.hrv_stress_score.toFixed(3) : "—"} />
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function TestPage() {
  return (
    <div className="min-h-screen bg-gray-950 text-white p-6">
      <div className="max-w-3xl mx-auto space-y-6">

        {/* Header */}
        <div className="flex items-center justify-between pb-2 border-b border-gray-800">
          <div>
            <h1 className="text-xl font-bold text-white">Module Verification</h1>
            <p className="text-xs text-gray-500 mt-0.5">Test each component in isolation before integration</p>
          </div>
          <Link href="/" className="text-xs text-indigo-400 hover:text-indigo-300 transition-colors">← Onboarding</Link>
        </div>

        {/* Modules */}
        <Section title="1 · StressEngine — normalisation & fusion (pure logic)">
          <EngineTest />
        </Section>

        <Section title="2 · InterventionPanel — all 4 levels">
          <InterventionTest />
        </Section>

        <Section title="3 · HRVIndicator — mocked states">
          <HRVTest />
        </Section>

        <Section title="4 · PoseCamera + usePoseDetection (live webcam)">
          <PoseTest />
        </Section>

        <Section title="5 · useRPPG + HRVIndicator (live rPPG • 60s calibration)">
          <RPPGTest />
        </Section>

        {/* Nav links */}
        <div className="rounded-2xl border border-gray-800 p-5 space-y-3">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Full-page flows</p>
          <div className="flex flex-wrap gap-3">
            {["/","/calibrate","/session","/history"].map(path => (
              <a key={path} href={path}
                className="px-4 py-2 rounded-xl bg-gray-900 border border-gray-800 text-sm text-gray-300 hover:text-white hover:border-gray-700 transition-all">
                {path === "/" ? "/ Onboarding" : path}
              </a>
            ))}
          </div>
        </div>

      </div>
    </div>
  );
}
