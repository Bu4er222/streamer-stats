-- 02_seed.sql
-- Наполнение базы данных учебными данными.
-- Пароли учётных записей:
--   admin@example.com    / Vania228
--   operator@example.com / ALEX6767
--   user@example.com     / Dvoishnik666
-- Запуск: psql -U postgres -d streamer_stats -f sql/02_seed.sql

INSERT INTO streamer_categories (code, title, sort_order) VALUES
    ('gaming',   'Игры',    1),
    ('chatting', 'Общение', 2),
    ('reviews',  'Обзоры',  3)
ON CONFLICT (code) DO NOTHING;

INSERT INTO streamer_statuses (code, title, sort_order) VALUES
    ('active',   'Активный',   1),
    ('inactive', 'Неактивный', 2),
    ('blocked',  'Заблокирован', 3)
ON CONFLICT (code) DO NOTHING;

INSERT INTO accounts (id, email, password_hash, full_name, role, email_confirmed, is_logged_in, is_blocked)
VALUES
    ('40000000-0000-4000-8000-000000000001', 'admin@example.com',
     '$2a$10$HYk4PmIdQ0N0kMaBc/hqt.ftKtZ3v3Is7RVTzXEhJHp1.b.HU7dnG',
     'Иван Петров', 'ADMIN', true, false, false),
    ('40000000-0000-4000-8000-000000000002', 'operator@example.com',
     '$2a$10$WjXPYIEn4La5cPDADTz/HeEe99w0UOLRuR1/S31l4oFU/BS38nUW.',
     'Алексей Смирнов', 'OPERATOR', true, false, false),
    ('40000000-0000-4000-8000-000000000003', 'user@example.com',
     '$2a$10$XBQFKD7mk1jDLRznY1zBpOtTqf3.h9p/BUIM.kbk6AKfflSZLtOOi',
     'Дмитрий Иванов', 'USER', true, false, false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO streamers
    (id, nickname, description, category_code, status_code, subscribers_count, average_online, rating, created_at, last_stream_at)
VALUES
    ('10000000-0000-4000-8000-000000000001', 'PixelMaster',
     'Стример по играм', 'gaming', 'active', 850000, 13150, 7228.90,
     '2025-01-10T12:00:00Z', '2025-02-01T18:00:00Z'),
    ('10000000-0000-4000-8000-000000000002', 'NightTalk',
     'Стример по общению', 'chatting', 'active', 320000, 5100, 2768.80,
     '2025-01-12T12:00:00Z', '2025-02-02T19:00:00Z'),
    ('10000000-0000-4000-8000-000000000003', 'GameReview',
     'Обзоры игр', 'reviews', 'inactive', 150000, NULL, NULL,
     '2025-01-15T12:00:00Z', NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO videos
    (id, streamer_id, youtube_video_id, title, description, type, status, duration_seconds, published_at)
VALUES
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
     'YtAbc123', 'Прохождение новой игры', 'Запись стрима', 'VIDEO', 'PUBLISHED', 3600,
     '2025-01-20T15:00:00Z'),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
     'YtDef456', 'Вечерний стрим', 'Вечерняя трансляция', 'STREAM', 'PUBLISHED', 14400,
     '2025-02-01T18:00:00Z'),
    ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002',
     'YtGhi789', 'Общение с подписчиками', 'Трансляция-общение', 'STREAM', 'PUBLISHED', 7200,
     '2025-02-02T19:00:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO statistics
    (id, video_id, views, likes, comments, subscribers_count, average_online, recorded_at)
VALUES
    ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
     125000, 8400, 620, 850000, 11800, '2025-02-01T12:00:00Z'),
    ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002',
     210000, 12000, 950, 850000, 14500, '2025-02-02T12:00:00Z'),
    ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003',
     54000, 3900, 430, 320000, 5100, '2025-02-03T12:00:00Z')
ON CONFLICT (id) DO NOTHING;
