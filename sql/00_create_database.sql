-- 00_create_database.sql
-- Создание базы данных PostgreSQL для проекта "Статистика популярных стримеров".
-- Запуск: psql -U postgres -f sql/00_create_database.sql

CREATE DATABASE streamer_stats
    WITH ENCODING 'UTF8';
