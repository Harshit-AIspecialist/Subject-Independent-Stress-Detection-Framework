-- ============================================================================
-- Stress Detection System — Initial Database Schema
-- ============================================================================
-- Run this migration in your Supabase SQL Editor or via the Supabase CLI.
-- ============================================================================

-- Enable the uuid-ossp extension for uuid_generate_v4()
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── users ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE users IS 'Registered users of the stress detection system.';

-- ── sessions ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sessions (
  id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at             TIMESTAMPTZ,
  baseline_hrv         FLOAT,
  baseline_pose_score  FLOAT,
  initial_self_report  INT,

  CONSTRAINT chk_self_report_range
    CHECK (initial_self_report IS NULL OR (initial_self_report >= 1 AND initial_self_report <= 10))
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);

COMMENT ON TABLE sessions IS 'Monitoring sessions. Each session captures a continuous stress-tracking period.';

-- ── signal_readings ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS signal_readings (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id         UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- HRV signals
  hrv_rmssd          FLOAT NOT NULL,
  hrv_lf_hf          FLOAT NOT NULL,

  -- Pose signals
  pose_slump_angle   FLOAT NOT NULL,
  pose_head_tilt     FLOAT NOT NULL,
  pose_fidget_rate   FLOAT NOT NULL,

  -- Self-report
  self_report_score  INT NOT NULL CHECK (self_report_score >= 1 AND self_report_score <= 10),

  -- Fused output
  fused_stress_score FLOAT NOT NULL,
  stress_level       INT NOT NULL CHECK (stress_level >= 1 AND stress_level <= 4)
);

CREATE INDEX idx_signal_readings_session_id ON signal_readings(session_id);
CREATE INDEX idx_signal_readings_recorded_at ON signal_readings(recorded_at);

COMMENT ON TABLE signal_readings IS 'Per-tick multimodal signal readings with fused stress scores.';

-- ── interventions ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS interventions (
  id                     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id             UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  signal_reading_id      UUID NOT NULL REFERENCES signal_readings(id) ON DELETE CASCADE,
  stress_level_triggered INT NOT NULL CHECK (stress_level_triggered >= 1 AND stress_level_triggered <= 4),
  suggestion_type        TEXT NOT NULL,
  suggestion_content     TEXT NOT NULL,
  shown_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  dismissed_at           TIMESTAMPTZ
);

CREATE INDEX idx_interventions_session_id ON interventions(session_id);
CREATE INDEX idx_interventions_signal_reading_id ON interventions(signal_reading_id);

COMMENT ON TABLE interventions IS 'Stress interventions suggested to users during high-stress episodes.';
