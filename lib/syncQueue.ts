import { isSupabaseConfigured, supabase } from "./supabase";
import type { Database } from "./database.types";

type TableName = keyof Database["public"]["Tables"];
type SyncPayload = Record<string, unknown>;
type RetryResult = { error: unknown };
type RetryUpdateQuery = PromiseLike<RetryResult> & {
  eq: (column: string, value: unknown) => RetryUpdateQuery;
};
type RetrySupabaseClient = {
  from: (table: TableName) => {
    insert: (payload: SyncPayload) => Promise<RetryResult>;
    update: (payload: SyncPayload) => RetryUpdateQuery;
  };
};

const retrySupabase = supabase as unknown as RetrySupabaseClient;

export interface SyncTask {
  id: string; // queue internal id
  table: TableName;
  operation: "insert" | "update";
  payload: SyncPayload;
  match?: Record<string, unknown>; // Used for updates to match the row
}

/**
 * Enqueue a database mutation into localStorage to retry later.
 * Logs the error and fires a toast event.
 */
export function enqueueSyncTask(task: Omit<SyncTask, "id">) {
  try {
    // 1. Log error with table and payload
    console.warn(`[SyncQueue] Write failed for table '${task.table}'. Queuing for retry. Payload:`, task.payload);

    // 2. Dispatch event for global toast notification
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("show-toast", { detail: "Data sync issue — will retry" }));
    }

    // 3. Save to localStorage queue
    const queueRaw = localStorage.getItem("stress_sync_queue");
    const queue: SyncTask[] = queueRaw ? JSON.parse(queueRaw) : [];
    
    // Fallback if crypto.randomUUID is not available in some environments
    const taskId = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).substring(2, 15);
      
    queue.push({ ...task, id: taskId });
    localStorage.setItem("stress_sync_queue", JSON.stringify(queue));
  } catch (err) {
    console.error("[SyncQueue] Failed to enqueue sync task:", err);
  }
}

/**
 * Start the background processor that checks the queue every 30 seconds
 * and attempts to process pending items incrementally.
 */
export function initSyncQueueProcessor() {
  if (typeof window === "undefined") return;
  if (!isSupabaseConfigured) return;

  const PROCESS_INTERVAL_MS = 30000;

  setInterval(async () => {
    const queueRaw = localStorage.getItem("stress_sync_queue");
    if (!queueRaw) return;

    let queue: SyncTask[];
    try {
      queue = JSON.parse(queueRaw);
    } catch {
      return; // unparseable queue
    }

    if (queue.length === 0) return;

    console.log(`[SyncQueue] Attempting to process ${queue.length} pending writes...`);
    const remainingQueue: SyncTask[] = [];

    // Attempt to process each queued task
    for (const task of queue) {
      let err: unknown = null;
      try {
        if (task.operation === "insert") {
          const { error } = await retrySupabase.from(task.table).insert(task.payload);
          err = error;
        } else if (task.operation === "update") {
          let query = retrySupabase.from(task.table).update(task.payload);
          if (task.match) {
            for (const [key, val] of Object.entries(task.match)) {
              query = query.eq(key, val);
            }
          }
          const { error } = await query;
          err = error;
        }
      } catch (exception) {
        err = exception;
      }

      if (err) {
        console.warn(`[SyncQueue] Retry failed for task ${task.id} (table: ${task.table}):`, err);
        remainingQueue.push(task); // keep it if it failed again
      } else {
        console.log(`[SyncQueue] Successfully synced task ${task.id} (table: ${task.table})`);
      }
    }

    // Update queue to only include items that still failed
    localStorage.setItem("stress_sync_queue", JSON.stringify(remainingQueue));
  }, PROCESS_INTERVAL_MS);
}
