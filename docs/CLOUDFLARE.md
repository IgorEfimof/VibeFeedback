# Подключение Cloudflare Worker и D1

Эта инструкция создаёт отдельный серверный API. Она **не публикует административный ключ в браузере**.

## 1. Создать базу D1

В Cloudflare Dashboard откройте **Workers & Pages → D1 SQL Database → Create database**.

Имя базы: `vibefeedback-db`.

Скопируйте Database ID и вставьте его вместо `REPLACE_WITH_D1_DATABASE_ID` в `worker/wrangler.toml`.

## 2. Применить схему

Из каталога `worker` выполните:

```bash
npx wrangler d1 migrations apply vibefeedback-db --remote
```

Если Wrangler попросит авторизацию, выполните `npx wrangler login`.

## 3. Задать административный ключ

Сгенерируйте длинный случайный ключ и сохраните его как Worker Secret:

```bash
npx wrangler secret put ADMIN_API_KEY
```

Не вставляйте этот ключ в `index.html`, публичный репозиторий или встраиваемую форму.

## 4. Развернуть Worker

```bash
cd worker
npm install -g wrangler
wrangler deploy
```

После публикации сохраните адрес Worker, например `https://vibefeedback-api.<account>.workers.dev`.

Проверка:

```bash
curl https://ВАШ-WORKER.workers.dev/api/health
```

## 5. Разрешённый домен

В `worker/wrangler.toml` переменная `ALLOWED_ORIGINS` задаёт список origin через запятую. Для GitHub Pages используется origin `https://igorefimof.github.io` (без пути репозитория).

Если форма будет встроена на другой сайт, добавьте его origin в список и повторно разверните Worker. Не используйте `*` для приватных данных.

## 6. Тест приёма отзыва

```bash
curl -X POST https://ВАШ-WORKER.workers.dev/api/feedback \
  -H "Content-Type: application/json" \
  -d '{"type":"idea","rating":5,"text":"Проверка серверного сохранения","email":"","page":"test"}'
```

Для чтения списка нужен административный ключ:

```bash
curl https://ВАШ-WORKER.workers.dev/api/feedback \
  -H "Authorization: Bearer ВАШ_АДМИН_КЛЮЧ"
```

## Что пока не реализовано

Это начальный API, а не готовая многопользовательская SaaS-система:
- нет регистрации пользователей, восстановления пароля и сессий;
- все отзывы пока относятся к одному проекту `default`;
- административное чтение защищено общим секретом, поэтому его нельзя вызывать напрямую из публичной HTML-страницы;
- публичный endpoint приёма нужно дополнить антиспамом и ограничением частоты запросов;
- интерфейс пока сохраняет отзывы в localStorage и ещё не синхронизирован с API.

Следующий этап — добавить безопасную авторизацию и подключить интерфейс к серверу так, чтобы у каждого аккаунта были отдельные проекты и данные.
