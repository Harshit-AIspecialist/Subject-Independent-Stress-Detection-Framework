import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

// Fallback to placeholder strings so createClient() doesn't throw at module
// load time when env vars are absent. Real DB calls will return auth errors.
const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://placeholder.supabase.co";
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "placeholder-anon-key";
export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL &&
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

if (!isSupabaseConfigured) {
  console.warn(
    "[supabase] Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY — " +
      "database operations will fail. Add credentials to .env.local."
  );
}

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey);
