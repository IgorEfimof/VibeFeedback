const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const VALID_TYPES = new Set(["idea", "bug", "praise", "question"]);
const VALID_STATUSES = new Set(["new", "progress", "done", "rejected"]);
const VALID_PRIORITIES = new Set(["p0", "p1", "p2", "p3"]);

function response(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers }
  });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true; // CLI/health checks; browser requests include Origin.
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",").map(x => x.trim()).filter(Boolean);
  return allowed.includes(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (origin && allowedOrigin(request, env)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function classify(type, rating, text) {
  const value = String(text || "").toLowerCase();
  const rules = [
    [/оплат|плат[её]ж|billing|payment/i, "Оплата"],
    [/скорост|медлен|тормоз|лаг|slow|performance/i, "Производительность"],
    [/ошиб|баг|слом|падает|не работает|error|bug|crash/i, "Ошибки"],
    [/дизайн|интерфейс|цвет|шрифт|удоб|ui|ux/i, "Интерфейс"],
    [/уведом|email|почт|пуш|письм|telegram|чат/i, "Уведомления"],
    [/добав|хотел|нужно|можно ли|функци|feature/i, "Функциональность"],
    [/докум|инструкц|справк|объясн/i, "Документация"]
  ];
  const tags = rules.filter(([pattern]) => pattern.test(value)).map(([, tag]) => tag).slice(0, 8);
  let priority = "p2";
  if (type === "bug" && rating !== null && rating <= 2) priority = "p0";
  else if (type === "bug" || (rating !== null && rating <= 2)) priority = "p1";
  else if (type === "praise") priority = "p3";
  return { tags, priority };
}

function validEmail(value) {
  return !value || (typeof value === "string" &&
    value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

async function handle(request, env) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    if (!allowedOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
    return new Response(null, { status: 204, headers: cors });
  }
  if (!allowedOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);

  if (url.pathname === "/api/health" && request.method === "GET") {
    return response({ ok: true, service: "VibeFeedback API", version: 1 }, 200, cors);
  }

  if (url.pathname === "/api/feedback" && request.method === "POST") {
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 20000) return response({ error: "Request is too large" }, 413, cors);

    let body;
    try { body = await request.json(); }
    catch { return response({ error: "Invalid JSON" }, 400, cors); }

    const text = typeof body.text === "string" ? body.text.trim() : "";
    const type = VALID_TYPES.has(body.type) ? body.type : null;
    const rating = body.rating === null || body.rating === "" || typeof body.rating === "undefined"
      ? null : Number(body.rating);
    const email = typeof body.email === "string" ? body.email.trim() : "";

    if (!type) return response({ error: "Invalid feedback type" }, 400, cors);
    if (text.length < 3 || text.length > 5000) return response({ error: "Text must be 3–5000 characters" }, 400, cors);
    if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5))
      return response({ error: "Rating must be between 1 and 5" }, 400, cors);
    if (!validEmail(email)) return response({ error: "Invalid email address" }, 400, cors);

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const page = typeof body.page === "string" ? body.page.slice(0, 200) : "";
    const { tags, priority } = classify(type, rating, text);

    try {
      await env.DB.prepare(
        "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)"
      ).bind(id, "default", type, rating, text, email, page, JSON.stringify(tags), priority, createdAt).run();
    } catch (error) {
      return response({ error: "Could not save feedback" }, 500, cors);
    }

    return response({ ok: true, id, created_at: createdAt, tags, priority }, 201, cors);
  }

  if (url.pathname === "/api/feedback" && request.method === "PATCH") {
    const supplied = request.headers.get("Authorization") || "";
    if (!env.ADMIN_API_KEY || supplied !== "Bearer " + env.ADMIN_API_KEY)
      return response({ error: "Unauthorized" }, 401, cors);

    let body;
    try { body = await request.json(); }
    catch { return response({ error: "Invalid JSON" }, 400, cors); }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    const status = body.status;
    const priority = body.priority;
    const tags = body.tags;

    if (!id || id.length > 100) return response({ error: "Invalid feedback id" }, 400, cors);
    if (!VALID_STATUSES.has(status)) return response({ error: "Invalid status" }, 400, cors);
    if (!VALID_PRIORITIES.has(priority)) return response({ error: "Invalid priority" }, 400, cors);
    if (!Array.isArray(tags) || tags.length > 20 ||
        tags.some(tag => typeof tag !== "string" || !tag.trim() || tag.length > 60)) {
      return response({ error: "Invalid tags" }, 400, cors);
    }

    try {
      const result = await env.DB.prepare(
        "UPDATE feedback SET status = ?, priority = ?, tags_json = ? WHERE id = ?"
      ).bind(status, priority, JSON.stringify(tags.map(tag => tag.trim())), id).run();
      if (!result.meta || result.meta.changes < 1)
        return response({ error: "Feedback not found" }, 404, cors);
      return response({ ok: true, id, status, priority, tags: tags.map(tag => tag.trim()) }, 200, cors);
    } catch (error) {
      return response({ error: "Could not update feedback" }, 500, cors);
    }
  }

  if (url.pathname === "/api/feedback" && request.method === "GET") {
    const supplied = request.headers.get("Authorization") || "";
    if (!env.ADMIN_API_KEY || supplied !== "Bearer " + env.ADMIN_API_KEY)
      return response({ error: "Unauthorized" }, 401, cors);

    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 100)));
    try {
      const result = await env.DB.prepare(
        "SELECT id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at FROM feedback ORDER BY created_at DESC LIMIT ?"
      ).bind(limit).all();
      const items = (result.results || []).map(row => ({
        ...row,
        tags: (() => { try { return JSON.parse(row.tags_json || "[]"); } catch { return []; } })()
      }));
      return response({ ok: true, items }, 200, cors);
    } catch (error) {
      return response({ error: "Could not read feedback" }, 500, cors);
    }
  }

  return response({ error: "Not found" }, 404, cors);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) { return response({ error: "Internal server error" }, 500); }
  }
};
