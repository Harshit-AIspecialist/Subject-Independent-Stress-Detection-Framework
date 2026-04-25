import Link from "next/link";
// import { supabase } from "@/lib/supabase";

export default async function HistoryPage() {
  // Mock data for initial scaffolding
  const mockSessions = [
    { id: "1", date: "Oct 24, 2026", duration: "45 min", avgScore: 2.1, avgLevel: 2 },
    { id: "2", date: "Oct 23, 2026", duration: "1h 15m", avgScore: 1.4, avgLevel: 1 },
    { id: "3", date: "Oct 21, 2026", duration: "30 min", avgScore: 3.2, avgLevel: 3 },
  ];

  return (
    <div className="flex flex-col min-h-screen bg-gray-950 text-white p-6">
      <header className="flex items-center justify-between py-4 border-b border-gray-800 mb-8 max-w-4xl mx-auto w-full">
        <Link href="/" className="text-gray-400 hover:text-white transition-colors">
          &larr; Back to Home
        </Link>
        <h1 className="text-xl font-medium">Session History</h1>
      </header>

      <main className="flex-1 flex flex-col max-w-4xl w-full mx-auto">
        {mockSessions.length === 0 ? (
          <div className="flex items-center justify-center flex-1 text-gray-500">
            <p>No past sessions found.</p>
          </div>
        ) : (
          <div className="grid gap-4">
            {mockSessions.map((session) => (
              <div 
                key={session.id} 
                className="flex items-center justify-between p-5 bg-gray-900 border border-gray-800 rounded-xl hover:bg-gray-800/50 transition-colors cursor-pointer"
              >
                <div>
                  <h3 className="text-lg font-medium text-gray-200">{session.date}</h3>
                  <p className="text-sm text-gray-500">Duration: {session.duration}</p>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <p className="text-sm text-gray-400">Avg Level</p>
                    <p className="text-xl font-semibold text-indigo-400">{session.avgLevel}</p>
                  </div>
                  <div className="w-10 h-10 rounded-full bg-gray-800 flex items-center justify-center text-gray-400">
                    &rarr;
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
