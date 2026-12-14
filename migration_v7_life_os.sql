-- Life OS v7 Migration: Smart CFO Finance, Flexible Diet Coach, Group Event Collector & Notification Escalation
-- Fully idempotent DDL safe to re-run on Supabase PostgreSQL.

-- 1. FINANCE BUDGETS (Monthly Total & Per-Category Caps with Once-Per-Month Alert Tracking)
CREATE TABLE IF NOT EXISTS finance_budgets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'TOTAL',
    monthly_limit NUMERIC(12, 2) NOT NULL CHECK (monthly_limit > 0),
    alert_80_sent_month TEXT,
    alert_100_sent_month TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE (telegram_id, category)
);

CREATE INDEX IF NOT EXISTS idx_finance_budgets_user
    ON finance_budgets(telegram_id);

-- 2. RECURRING COMMITMENTS (Monthly Bills, Subscriptions, Rent, Gym)
CREATE TABLE IF NOT EXISTS recurring_commitments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL DEFAULT 'شخصي',
    due_day INT NOT NULL DEFAULT 1 CHECK (due_day BETWEEN 1 AND 31),
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_paid_month TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recurring_commitments_user
    ON recurring_commitments(telegram_id, is_active);

-- 3. DIET PROFILES (Flexible Nutrition Targets & Presets)
CREATE TABLE IF NOT EXISTS diet_profiles (
    telegram_id TEXT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
    goal_mode TEXT NOT NULL DEFAULT 'flexible',
    daily_calories_target INT NOT NULL DEFAULT 2200,
    daily_protein_g_target INT NOT NULL DEFAULT 140,
    daily_carbs_g_target INT NOT NULL DEFAULT 220,
    daily_fat_g_target INT NOT NULL DEFAULT 70,
    daily_water_ml_target INT NOT NULL DEFAULT 3000,
    weight_kg NUMERIC(5, 2),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 4. DIET LOGS (Daily Meals & Water Intake in Africa/Cairo)
CREATE TABLE IF NOT EXISTS diet_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
    log_date DATE NOT NULL,
    meal_type TEXT NOT NULL DEFAULT 'meal',
    meal_title TEXT NOT NULL,
    calories INT NOT NULL DEFAULT 0,
    protein_g NUMERIC(6, 1) NOT NULL DEFAULT 0,
    carbs_g NUMERIC(6, 1) NOT NULL DEFAULT 0,
    fat_g NUMERIC(6, 1) NOT NULL DEFAULT 0,
    water_ml INT NOT NULL DEFAULT 0,
    source TEXT DEFAULT 'chat',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_diet_logs_user_date
    ON diet_logs(telegram_id, log_date);

-- 5. COLLECTED GROUP EVENTS (WhatsApp / Telegram Group Announcements Queue)
CREATE TABLE IF NOT EXISTS collected_group_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
    source_chat_id TEXT,
    source_chat_title TEXT,
    raw_text TEXT NOT NULL,
    event_type TEXT NOT NULL DEFAULT 'ANNOUNCEMENT',
    title TEXT NOT NULL,
    event_date DATE,
    event_time TIME,
    course_name TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_task_id UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collected_group_events_user_status
    ON collected_group_events(telegram_id, status);

-- 6. NOTIFICATIONS ESCALATION COLUMNS (Ring Mode & Escalation Tracking)
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS ring_mode TEXT DEFAULT 'NONE';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;
