# Streamer Stats API

Лабораторные работы №4 и №5 по дисциплине «Технологии разработки программного обеспечения».
Тема: «Статистика популярных русскоязычных стримеров YouTube».

## Стек

- Node.js 20+, Express 4
- PostgreSQL 16
- `pg`, `bcryptjs`, `dotenv`, `swagger-ui-express`, `yamljs`

## Структура

- `src/server.js` — REST API, middleware 403/429, Swagger UI, пересчёт показателей;
- `openapi.yaml` — спецификация OpenAPI 3.0.3;
- `sql/00_create_database.sql` — создание базы данных;
- `sql/01_schema.sql` — таблицы, справочники, индексы, триггеры;
- `sql/02_seed.sql` — примеры данных и учётные записи;
- `Dockerfile`, `docker-compose.yml` — развёртывание в Docker.

## Учётные записи (учебные)

| Роль | Email | Пароль |
|---|---|---|
| Администратор | `admin@example.com` | `Vania228` |
| Оператор | `operator@example.com` | `ALEX6767` |
| Пользователь | `user@example.com` | `Dvoishnik666` |

## Локальный запуск

1. Создать базу и выполнить SQL-скрипты:

```bash
psql -U postgres -f sql/00_create_database.sql
psql -U postgres -d streamer_stats -f sql/01_schema.sql
psql -U postgres -d streamer_stats -f sql/02_seed.sql
```

2. Создать `.env` на основе `.env.example`:

```env
PORT=4000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/streamer_stats
RATE_LIMIT_MAX=100
RATE_LIMIT_WINDOW_MS=60000
```

3. Установить зависимости и запустить:

```bash
npm install
npm run db:deploy
npm start
```

Проверить состояние базы можно командой:

```bash
npm run db:inspect
```

Проверить основные сценарии API (при запущенном сервере):

```bash
npm test
```

API: `http://localhost:4000/api/v1`
Документация Swagger UI: `http://localhost:4000/api-docs`
OpenAPI JSON: `http://localhost:4000/api-docs.json`

Публичное развёртывание на Render: `https://streamer-stats-api.onrender.com`
Swagger UI: `https://streamer-stats-api.onrender.com/api-docs`

## Запуск в Docker

```bash
docker compose up -d --build
```

При старте контейнера `db` автоматически выполняются `sql/01_schema.sql` и `sql/02_seed.sql`.
API доступен на `http://localhost:4000/api/v1`, документация — `http://localhost:4000/api-docs`.

Остановка:

```bash
docker compose down
```

Полное удаление базы (volume):

```bash
docker compose down -v
```

## Развёртывание на Render

В репозитории есть `render.yaml` (Blueprint): PostgreSQL 16 и веб-сервис Node.js.
При каждом деплое выполняются `npm run db:apply` и `npm start`; SQL-скрипты создают
таблицы и наполняют справочники, после чего сервер доступен по публичному адресу.
Swagger UI на развёрнутом сервере: `<публичный URL>/api-docs`.

## Docker Hub

```bash
docker login
docker build -t bu4er222/streamer-stats:latest .
docker push bu4er222/streamer-stats:latest
docker run -d --name streamer-stats-api -p 4000:4000 \
  -e DATABASE_URL=postgresql://postgres:postgres@host.docker.internal:5432/streamer_stats \
  bu4er222/streamer-stats:latest
```

## Middleware

- `requireRole(...roles)` — проверка роли, возвращает `403 FORBIDDEN`;
- `rateLimit` — ручной лимитер запросов (по умолчанию 100 запросов в минуту с одного IP),
  возвращает `429 TOO_MANY_REQUESTS` и заголовок `Retry-After`.

## Основные эндпоинты

| Метод | Путь | Доступ |
|---|---|---|
| POST | `/api/v1/auth/register`, `/auth/confirm-email`, `/auth/login`, `/auth/password-reset` | Гость |
| POST | `/api/v1/auth/logout`, GET `/api/v1/account` | USER, OPERATOR, ADMIN |
| GET | `/api/v1/streamers`, `/api/v1/streamers/{id}` | Все |
| POST/PATCH/DELETE | `/api/v1/streamers` | ADMIN |
| GET | `/api/v1/videos`, `/api/v1/videos/{id}` | USER, OPERATOR, ADMIN |
| POST/PATCH/DELETE | `/api/v1/videos` | OPERATOR, ADMIN |
| GET | `/api/v1/statistics`, `/api/v1/statistics/{id}` | OPERATOR, ADMIN |
| POST/PATCH/DELETE | `/api/v1/statistics` | OPERATOR, ADMIN |
| GET/POST/PATCH | `/api/v1/operators`, `/api/v1/operators/{id}` | ADMIN |
| POST | `/api/v1/operators/{id}/block` | ADMIN |

Подробное описание — в `openapi.yaml` и Swagger UI.
