"use client";

import { useEffect, useState } from "react";
import { initSyncQueueProcessor } from "@/lib/syncQueue";

export function GlobalToast() {
  const [toast, setToast] = useState<string | null>(null);

  // Initialize the background retry queue processor once
  useEffect(() => {
    initSyncQueueProcessor();
  }, []);

  useEffect(() => {
    const handleToast = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      setToast(customEvent.detail);
      
      // Auto-dismiss after 3 seconds
      setTimeout(() => {
        setToast(null);
      }, 3000);
    };

    window.addEventListener("show-toast", handleToast);
    return () => window.removeEventListener("show-toast", handleToast);
  }, []);

  if (!toast) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] px-5 py-3 bg-gray-800 border border-gray-700 rounded-2xl shadow-xl text-sm text-white font-medium animate-fade-up pointer-events-none">
      {toast}
      <style>{`
        @keyframes fade-up {
          from { opacity: 0; transform: translate(-50%, 1rem); }
          to   { opacity: 1; transform: translate(-50%, 0);    }
        }
        .animate-fade-up {
          animation: fade-up 0.25s ease-out;
        }
      `}</style>
    </div>
  );
}
