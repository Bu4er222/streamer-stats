-- 01_schema.sql
-- Схема базы данных: справочники, основные таблицы, индексы и триггеры.
-- Запуск: psql -U postgres -d streamer_stats -f sql/01_schema.sql

-- Справочник категорий стримеров
CREATE TABLE IF NOT EXISTS streamer_categories (
    code        varchar(32) PRIMARY KEY,
    title       varchar(100) NOT NULL UNIQUE,
    sort_order  smallint NOT NULL UNIQUE
);

-- Справочник статусов стримеров
CREATE TABLE IF NOT EXISTS streamer_statuses (
    code        varchar(32) PRIMARY KEY,
    title       varchar(100) NOT NULL UNIQUE,
    sort_order  smallint NOT NULL UNIQUE
);

-- Стримеры
CREATE TABLE IF NOT EXISTS streamers (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    nickname          varchar(100) NOT NULL UNIQUE CHECK (length(trim(nickname)) > 0),
    description       varchar(500),
    category_code     varchar(32) NOT NULL REFERENCES streamer_categories(code),
    status_code       varchar(32) NOT NULL REFERENCES streamer_statuses(code),
    subscribers_count bigint NOT NULL DEFAULT 0 CHECK (subscribers_count >= 0),
    average_online    integer CHECK (average_online >= 0),
    rating            numeric(8, 2),
    created_at        timestamptz NOT NULL DEFAULT now(),
    last_stream_at    timestamptz,
    updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Видео и трансляции
CREATE TABLE IF NOT EXISTS videos (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    streamer_id      uuid NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
    youtube_video_id varchar(32) NOT NULL UNIQUE,
    title            varchar(300) NOT NULL CHECK (length(trim(title)) > 0),
    description      text,
    type             varchar(16) NOT NULL CHECK (type IN ('VIDEO', 'STREAM')),
    status           varchar(32) NOT NULL CHECK (status IN ('PUBLISHED', 'DRAFT', 'ARCHIVED')),
    duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
    published_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Статистические записи по видео/трансляциям
CREATE TABLE IF NOT EXISTS statistics (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id          uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    views             bigint NOT NULL DEFAULT 0 CHECK (views >= 0),
    likes             bigint NOT NULL DEFAULT 0 CHECK (likes >= 0),
    comments          bigint NOT NULL DEFAULT 0 CHECK (comments >= 0),
    subscribers_count bigint CHECK (subscribers_count >= 0),
    average_online    integer CHECK (average_online >= 0),
    recorded_at       timestamptz NOT NULL DEFAULT now()
);

-- Учётные записи (USER, OPERATOR, ADMIN). Гость строкой не является.
CREATE TABLE IF NOT EXISTS accounts (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email           varchar(320) NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash   text NOT NULL,
    full_name       varchar(200) NOT NULL CHECK (length(trim(full_name)) > 0),
    role            varchar(16) NOT NULL CHECK (role IN ('USER', 'OPERATOR', 'ADMIN')),
    email_confirmed boolean NOT NULL DEFAULT false,
    is_logged_in    boolean NOT NULL DEFAULT false,
    is_blocked      boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Индексы
CREATE INDEX IF NOT EXISTS idx_videos_streamer_id ON videos (streamer_id);
CREATE INDEX IF NOT EXISTS idx_statistics_video_id ON statistics (video_id);
CREATE INDEX IF NOT EXISTS idx_statistics_recorded_at ON statistics (recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounts_role ON accounts (role);

-- Триггер обновления поля updated_at
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounts_updated_at ON accounts;
CREATE TRIGGER trg_accounts_updated_at
    BEFORE UPDATE ON accounts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_streamers_updated_at ON streamers;
CREATE TRIGGER trg_streamers_updated_at
    BEFORE UPDATE ON streamers
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_videos_updated_at ON videos;
CREATE TRIGGER trg_videos_updated_at
    BEFORE UPDATE ON videos
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
