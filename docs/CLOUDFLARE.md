# Cloudflare: окружение, база данных и публикация

Этот документ описывает текущую конфигурацию VibeFeedback. Production и preview используют разные Cloudflare Worker и D1-базы. Не подключайте preview к production-базе.

## Production

- Pages: [https://vibefeedback.pages.dev/](https://vibefeedback.pages.dev/)
- Worker: [https://vibefeedback-api.rromanov2023.workers.dev](https://vibefeedback-api.rromanov2023.workers.dev)
- D1 database: `vibefeedback-db`
- Конфигурация: `worker/wrangler.toml`

## Preview

- Pages project: `vibefeedback`, отдельная ветка публикации для каждого pull request (`pr-<номер>`)
- Worker: `vibefeedback-api-preview`
- D1 database: `vibefeedback-preview-db`
- Конфигурация: `worker/wrangler.preview.toml`

Preview предназначен для проверки изменений до их попадания в `main`. Не используйте в нём реальные пользовательские данные.

## Настройка Cloudflare

### 1. D1

Production-конфигурация уже содержит имя и ID базы `vibefeedback-db`, preview-конфигурация — `vibefeedback-preview-db`. При создании нового окружения создайте отдельную D1-базу и укажите её ID в соответствующем TOML-файле.

Миграции находятся в `worker/migrations/`. Для production из каталога `worker`:

```bash
npx wrangler@4 d1 migrations apply vibefeedback-db --remote
```

Для preview:

```bash
npx wrangler@4 d1 migrations apply vibefeedback-preview-db --remote --config wrangler.preview.toml
```

Не редактируйте уже применённые миграции. Для изменений схемы добавляйте новую миграцию со следующим свободным номером.

### 2. Переменные и секреты Worker

В `worker/wrangler.toml` и `worker/wrangler.preview.toml` задана переменная `ALLOWED_ORIGINS`. Она определяет разрешённые источники браузерных запросов. При добавлении нового домена обновите список и опубликуйте Worker.

Для автоматической публикации в GitHub Actions должны быть настроены repository secrets:

- `CLOUDFLARE_API_TOKEN` — API-токен Cloudflare с необходимыми правами на Workers, Pages и D1.
- `CLOUDFLARE_ACCOUNT_ID` — ID аккаунта Cloudflare.

Секрет `ADMIN_API_KEY` нужен только для оставшихся совместимых административных маршрутов `GET/PATCH /api/feedback`. Не добавляйте его в `index.html`, настройки frontend или публичные формы. Основной пользовательский интерфейс работает через аккаунты и проектные маршруты API.

### 3. Публикация

При push в `main` GitHub Actions выполняет проверки, применяет D1-миграции и публикует Worker и Pages. Для pull request запускаются проверки и изолированное preview-развёртывание.

Не запускайте ручную публикацию с preview-конфигурацией против production-окружения.

## Проверка после публикации

Откройте:

```text
https://vibefeedback-api.rromanov2023.workers.dev/api/health
```

Ожидаемый ответ:

```json
{"ok":true,"service":"VibeFeedback API","version":1}
```

Затем откройте основной сайт: [https://vibefeedback.pages.dev/](https://vibefeedback.pages.dev/). Проверьте регистрацию/вход тестового аккаунта, создание проекта и отправку тестового отзыва. Не используйте для теста чужие учётные данные.

## Основные маршруты API

| Метод | Маршрут | Доступ |
|---|---|---|
| `GET` | `/api/health` | Публичный |
| `POST` | `/api/auth/register` | Публичный, с ограничением частоты |
| `POST` | `/api/auth/login` | Публичный, с ограничением частоты |
| `GET` | `/api/auth/me` | По сессионной cookie |
| `POST` | `/api/auth/logout` | Сессия + CSRF |
| `GET` | `/api/projects/{projectId}/feedback` | Владелец проекта |
| `PATCH` | `/api/projects/{projectId}/feedback` | Владелец проекта + CSRF |
| `POST` | `/api/feedback` | Публичный, по публичному ID проекта |

Совместимые административные маршруты `GET/PATCH /api/feedback` требуют заголовок `Authorization: Bearer <ADMIN_API_KEY>`. Не вызывайте их из публичного браузерного приложения: секрет нельзя раскрывать клиенту.

## Меры безопасности, реализованные сейчас

- Пароли хешируются PBKDF2-SHA-256 с солью.
- Сессионный токен хранится в cookie с флагами HttpOnly, Secure и SameSite=Lax.
- Для изменяющих действий применяется CSRF-проверка.
- Проверяется Origin браузерного запроса.
- Регистрация: не более 5 попыток с одного IP за 1 час.
- Вход: не более 10 попыток с одного IP за 15 минут.
- Публичная форма: не более 20 отправок с одного IP за 10 минут.
- Для ограничения частоты используются ротируемые SHA-256-хеши; исходные IP в таблице лимитов не сохраняются.

Ограничения не заменяют полноценную антиспам-систему и мониторинг злоупотреблений.

## Известные продуктовые ограничения

На текущий момент не реализованы подтверждение email и восстановление пароля. В интерфейсе доступны экспорт данных аккаунта в JSON и удаление аккаунта с подтверждением повторным вводом адреса электронной почты и дополнительным подтверждением действия. Это подтверждение не является проверкой владения почтовым ящиком.

В репозитории пока нет опубликованных отдельных страниц политики конфиденциальности и условий использования. Перед приёмом реальных данных клиентов и широким коммерческим запуском необходимо подготовить и проверить эти документы, правила хранения и удаления данных, а также процедуру обработки запросов пользователей.
