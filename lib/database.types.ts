/**
 * TypeScript types generated from the Supabase database schema.
 * These types provide compile-time safety for all Supabase queries.
 *
 * To regenerate after schema changes, run:
 *   npx supabase gen types typescript --local > lib/database.types.ts
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      users: {
        Row: {
          id: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      sessions: {
        Row: {
          id: string;
          user_id: string;
          started_at: string;
          ended_at: string | null;
          baseline_hrv: number | null;
          baseline_pose_score: number | null;
          initial_self_report: number | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          started_at?: string;
          ended_at?: string | null;
          baseline_hrv?: number | null;
          baseline_pose_score?: number | null;
          initial_self_report?: number | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          started_at?: string;
          ended_at?: string | null;
          baseline_hrv?: number | null;
          baseline_pose_score?: number | null;
          initial_self_report?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "sessions_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      signal_readings: {
        Row: {
          id: string;
          session_id: string;
          recorded_at: string;
          hrv_rmssd: number;
          hrv_lf_hf: number;
          pose_slump_angle: number;
          pose_head_tilt: number;
          pose_fidget_rate: number;
          self_report_score: number;
          fused_stress_score: number;
          stress_level: number;
        };
        Insert: {
          id?: string;
          session_id: string;
          recorded_at?: string;
          hrv_rmssd: number;
          hrv_lf_hf: number;
          pose_slump_angle: number;
          pose_head_tilt: number;
          pose_fidget_rate: number;
          self_report_score: number;
          fused_stress_score: number;
          stress_level: number;
        };
        Update: {
          id?: string;
          session_id?: string;
          recorded_at?: string;
          hrv_rmssd?: number;
          hrv_lf_hf?: number;
          pose_slump_angle?: number;
          pose_head_tilt?: number;
          pose_fidget_rate?: number;
          self_report_score?: number;
          fused_stress_score?: number;
          stress_level?: number;
        };
        Relationships: [
          {
            foreignKeyName: "signal_readings_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "sessions";
            referencedColumns: ["id"];
          }
        ];
      };
      interventions: {
        Row: {
          id: string;
          session_id: string;
          signal_reading_id: string;
          stress_level_triggered: number;
          suggestion_type: string;
          suggestion_content: string;
          shown_at: string;
          dismissed_at: string | null;
        };
        Insert: {
          id?: string;
          session_id: string;
          signal_reading_id: string;
          stress_level_triggered: number;
          suggestion_type: string;
          suggestion_content: string;
          shown_at?: string;
          dismissed_at?: string | null;
        };
        Update: {
          id?: string;
          session_id?: string;
          signal_reading_id?: string;
          stress_level_triggered?: number;
          suggestion_type?: string;
          suggestion_content?: string;
          shown_at?: string;
          dismissed_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "interventions_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "sessions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "interventions_signal_reading_id_fkey";
            columns: ["signal_reading_id"];
            isOneToOne: false;
            referencedRelation: "signal_readings";
            referencedColumns: ["id"];
          }
        ];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
  };
};
