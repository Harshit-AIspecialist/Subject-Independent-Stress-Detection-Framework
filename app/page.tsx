"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { enqueueSyncTask } from "@/lib/syncQueue";

export default function OnboardingPage() {
  const [name, setName] = useState("");
  const [stress, setStress] = useState<number>(5);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const getStressDescription = (val: number) => {
    if (val <= 3) return "Feeling calm";
    if (val <= 6) return "Mild tension";
    if (val <= 8) return "Noticeably stressed";
    return "High stress — let's monitor this";
  };

  const getStressColor = (val: number) => {
    if (val <= 3) return "text-emerald-400";
    if (val <= 6) return "text-yellow-400";
    if (val <= 8) return "text-orange-400";
    return "text-rose-500";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    
    setLoading(true);
    try {
      const generatedUserId = typeof crypto !== "undefined" && crypto.randomUUID 
        ? crypto.randomUUID() 
        : Math.random().toString(36).substring(2, 15);
      const generatedSessionId = typeof crypto !== "undefined" && crypto.randomUUID 
        ? crypto.randomUUID() 
        : Math.random().toString(36).substring(2, 15);

      const userPayload = {
        id: generatedUserId,
        name: name.trim(),
      };

      if (isSupabaseConfigured) {
        // 1. Create a user
        const { error: userError } = await supabase
          .from("users")
          .insert(userPayload);

        if (userError) {
          enqueueSyncTask({
            table: "users",
            operation: "insert",
            payload: userPayload,
          });
        }
      } else {
        enqueueSyncTask({
          table: "users",
          operation: "insert",
          payload: userPayload,
        });
      }
      
      const sessionPayload = {
        id: generatedSessionId,
        user_id: generatedUserId,
        initial_self_report: stress,
        started_at: new Date().toISOString(),
      };

      if (isSupabaseConfigured) {
        // 2. Create a session
        const { error: sessionError } = await supabase
          .from("sessions")
          .insert(sessionPayload);

        if (sessionError) {
          enqueueSyncTask({
            table: "sessions",
            operation: "insert",
            payload: sessionPayload,
          });
        }
      } else {
        enqueueSyncTask({
          table: "sessions",
          operation: "insert",
          payload: sessionPayload,
        });
      }
      
      // 3. Store session ID locally
      localStorage.setItem("stress_session_id", generatedSessionId);
      
      // 4. Redirect to baseline calibration before live monitoring
      router.push("/calibrate");
      
    } catch (err: unknown) {
      console.error("Error creating session:", err);
      const message = err instanceof Error ? err.message : "Please try again.";
      alert("Failed to start session. " + message);
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-6 bg-black text-white relative overflow-hidden">
      {/* Dynamic Background Glows */}
      <div className="absolute top-0 -translate-y-1/2 left-1/2 -translate-x-1/2 w-[800px] h-[400px] bg-indigo-500/20 blur-[120px] rounded-full pointer-events-none" />
      <div className="absolute bottom-0 translate-y-1/2 left-1/2 -translate-x-1/2 w-[600px] h-[300px] bg-purple-500/10 blur-[100px] rounded-full pointer-events-none" />

      {/* Main Centered Card */}
      <div className="w-full max-w-md bg-gray-900/60 backdrop-blur-xl p-8 sm:p-10 rounded-3xl shadow-2xl border border-gray-800 relative z-10 animate-fade-in">
        <div className="text-center mb-10">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-3 bg-gradient-to-r from-indigo-400 via-purple-400 to-pink-400 text-transparent bg-clip-text">
            Stress Monitor
          </h1>
          <p className="text-sm text-gray-400">Let&apos;s check in before we begin.</p>
        </div>
        
        <form onSubmit={handleSubmit} className="space-y-8">
          <div className="space-y-3">
            <label htmlFor="name" className="block text-sm font-medium text-gray-300">
              Full Name
            </label>
            <input
              id="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="How should we call you?"
              className="w-full px-5 py-4 rounded-xl bg-gray-950/50 border border-gray-800 text-white placeholder:text-gray-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 transition-all font-medium"
            />
          </div>

          <div className="space-y-5 p-6 rounded-2xl bg-gray-950/30 border border-gray-800/50">
            <div className="flex justify-between items-baseline mb-4">
              <label htmlFor="stress" className="block text-sm font-medium text-gray-300">
                Current Stress Level
              </label>
              <div className="flex items-end gap-1">
                <span className={`text-4xl font-bold tracking-tighter transition-colors duration-300 ${getStressColor(stress)}`}>
                  {stress}
                </span>
                <span className="text-sm text-gray-500 mb-1 font-medium">/ 10</span>
              </div>
            </div>
            
            <div className="relative pt-1 group">
              <input
                id="stress"
                type="range"
                min="1"
                max="10"
                value={stress}
                onChange={(e) => setStress(Number(e.target.value))}
                className="w-full h-3 rounded-full appearance-none cursor-pointer outline-none transition-transform 
                           [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 [&::-webkit-slider-thumb]:h-6 
                           [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:shadow-lg 
                           [&::-webkit-slider-thumb]:border-4 [&::-webkit-slider-thumb]:border-gray-900
                           [&::-moz-range-thumb]:w-6 [&::-moz-range-thumb]:h-6 [&::-moz-range-thumb]:bg-white 
                           [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-4 [&::-moz-range-thumb]:border-gray-900"
                style={{
                  background: 'linear-gradient(to right, #10b981 0%, #eab308 50%, #f43f5e 100%)',
                }}
              />
              <div className="flex justify-between text-xs text-gray-500 mt-3 px-1 font-medium">
                <span>Relaxed (1)</span>
                <span>Overwhelmed (10)</span>
              </div>
            </div>
            
            <div className="pt-2 text-center h-6">
              <p className="text-base font-medium text-gray-300 transition-all">
                {getStressDescription(stress)}
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || !name.trim()}
            className="w-full rounded-xl bg-white text-black px-8 py-4 font-bold text-lg hover:bg-gray-200 focus:ring-4 focus:ring-white/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_0_20px_rgba(255,255,255,0.1)] hover:shadow-[0_0_30px_rgba(255,255,255,0.2)] active:scale-[0.98]"
          >
            {loading ? "Starting Session..." : "Start Monitoring \u2192"}
          </button>
        </form>
      </div>
    </div>
  );
}
