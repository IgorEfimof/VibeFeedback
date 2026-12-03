const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const VALID_TYPES = new Set(["idea", "bug", "praise", "question"]);
const VALID_STATUSES = new Set(["new", "progress", "done", "rejected"]);
const VALID_PRIORITIES = new Set(["p0", "p1", "p2", "p3"]);
const PASSWORD_ITERATIONS = 100000;
const PASSWORD_VERSION = 1;
const SESSION_SECONDS = 60 * 60 * 24 * 30;
const SESSION_COOKIE = "__Host-vf_session";
const CSRF_COOKIE = "vf_csrf";

function response(data, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", JSON_HEADERS["content-type"]);
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders
  });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  return allowed.some(value => {
    if (value === origin) return true;
    if (value === "https://*.vibefeedback.pages.dev") {
      return origin.startsWith("https://") &&
        origin.endsWith(".vibefeedback.pages.dev") &&
        origin !== "https://vibefeedback.pages.dev";
    }
    return false;
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CSRF-Token, Idempotency-Key",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (origin && allowedOrigin(request, env)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function requireBrowserOrigin(request, env) {
  const origin = request.headers.get("Origin");
  return Boolean(origin && allowedOrigin(request, env));
}

function randomToken(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function passwordHash(password, salt, iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    salt,
    iterations,
    hash: "SHA-256"
  }, key, 256);
  return new Uint8Array(bits);
}

function getCookie(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function sessionCookie(token, maxAge = SESSION_SECONDS) {
  return SESSION_COOKIE + "=" + token + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Lax";
}

function csrfCookie(token, maxAge = SESSION_SECONDS) {
  return CSRF_COOKIE + "=" + token + "; Path=/; Max-Age=" + maxAge + "; Secure; SameSite=Strict";
}

function appendCookies(headers, values) {
  for (const value of values) headers.append("Set-Cookie", value);
  return headers;
}

async function issueSession(userId, env) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_SECONDS * 1000).toISOString();
  const tokenHash = await sha256(token);
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)"
  ).bind(id, userId, tokenHash, createdAt, expiresAt, createdAt).run();
  return { token, csrf, expiresAt };
}

async function currentUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || token.length > 200) return null;
  const tokenHash = await sha256(token);
  const now = new Date().toISOString();
  const row = await env.DB.prepare(
    "SELECT s.id AS session_id, s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL LIMIT 1"
  ).bind(tokenHash, now).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").bind(now, row.session_id).run();
  return row;
}

function validCsrf(request) {
  const cookieToken = getCookie(request, CSRF_COOKIE);
  const headerToken = request.headers.get("X-CSRF-Token") || "";
  return Boolean(cookieToken && headerToken && cookieToken.length >= 24 &&
    cookieToken.length <= 100 && cookieToken === headerToken);
}

async function rateLimited(request, env, action, limit, windowSeconds) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  // Rotate the bucket hash each window so requests cannot be linked by a stable IP-derived key.
  const bucketHash = await sha256(action + ":" + ip + ":" + windowStart);
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM auth_rate_limits WHERE window_start < ?"
    ).bind(now - 86400),
    env.DB.prepare(
      "INSERT INTO auth_rate_limits (bucket_hash, window_start, hits) VALUES (?, ?, 1) ON CONFLICT(bucket_hash) DO UPDATE SET hits = auth_rate_limits.hits + 1"
    ).bind(bucketHash, windowStart)
  ]);
  const row = await env.DB.prepare("SELECT hits FROM auth_rate_limits WHERE bucket_hash = ?").bind(bucketHash).first();
  return Number(row?.hits || 0) > limit;
}

async function parseJson(request) {
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json"))
    return { ok: false, error: "Content-Type must be application/json" };
  let raw;
  try { raw = await request.text(); } catch { return { ok: false, error: "Invalid request body" }; }
  if (new TextEncoder().encode(raw).byteLength > 12000)
    return { ok: false, error: "Request is too large" };
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return { ok: false, error: "JSON body must be an object" };
    return { ok: true, value };
  } catch {
    return { ok: false, error: "Invalid JSON" };
  }
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 &&
    /^[\x21-\x7E]+$/.test(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function authRegister(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (await rateLimited(request, env, "register", 5, 3600))
    return response({ error: "Too many registration attempts. Please try again later." }, 429, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const body = parsed.value;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!validEmail(email)) return response({ error: "Enter a valid ASCII email address. International domains must use IDNA/Punycode." }, 400, cors);
  if (password.length < 10 || password.length > 128)
    return response({ error: "Password must contain 10–128 characters." }, 400, cors);

  const userId = crypto.randomUUID();
  const now = new Date().toISOString();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await passwordHash(password, salt);
  const projectId = crypto.randomUUID();
  const publicId = randomToken(18);
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, email, password_hash, password_salt, password_algorithm, password_iterations, password_hash_version, created_at, updated_at) VALUES (?, ?, ?, ?, 'PBKDF2-SHA-256', ?, ?, ?, ?)"
      ).bind(userId, email, toBase64(hash), toBase64(salt), PASSWORD_ITERATIONS, PASSWORD_VERSION, now, now),
      env.DB.prepare(
        "INSERT INTO projects (id, owner_user_id, name, public_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(projectId, userId, "Мой первый проект", publicId, now, now)
    ]);
    const session = await issueSession(userId, env);
    const headers = appendCookies(new Headers(cors), [
      sessionCookie(session.token),
      csrfCookie(session.csrf)
    ]);
    return response({
      ok: true,
      user: { id: userId, email },
      project: { id: projectId, name: "Мой первый проект", public_id: publicId },
      csrf_token: session.csrf,
      email_verification_required: false,
      password_reset_available: false
    }, 201, headers);
  } catch (error) {
    console.error("Account creation failed:", error?.message || "unknown error");
    if (String(error?.message || "").includes("UNIQUE")) return response({ error: "An account with this email already exists." }, 409, cors);
    return response({ error: "Could not create account." }, 500, cors);
  }
}

async function authLogin(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (await rateLimited(request, env, "login", 10, 900))
    return response({ error: "Too many sign-in attempts. Please try again later." }, 429, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const body = parsed.value;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!validEmail(email) || password.length > 128) return response({ error: "Invalid email or password." }, 401, cors);

  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, password_salt, password_algorithm, password_iterations, password_hash_version FROM users WHERE email = ? AND disabled_at IS NULL LIMIT 1"
  ).bind(email).first();

  // Perform a PBKDF2 operation even when the account does not exist.
  const salt = user ? fromBase64(user.password_salt) : new Uint8Array(16);
  const iterations = user && user.password_algorithm === "PBKDF2-SHA-256" &&
    Number(user.password_hash_version) === PASSWORD_VERSION
    ? Number(user.password_iterations) : PASSWORD_ITERATIONS;
  const calculated = await passwordHash(password, salt, iterations);
  const expected = user ? fromBase64(user.password_hash) : new Uint8Array(32);
  let difference = calculated.length ^ expected.length;
  for (let i = 0; i < calculated.length; i++) difference |= calculated[i] ^ (expected[i] || 0);
  const match = difference === 0;
  if (!user || !match || user.password_algorithm !== "PBKDF2-SHA-256" ||
      Number(user.password_hash_version) !== PASSWORD_VERSION) {
    return response({ error: "Invalid email or password." }, 401, cors);
  }

  const session = await issueSession(user.id, env);
  const headers = appendCookies(new Headers(cors), [
    sessionCookie(session.token),
    csrfCookie(session.csrf)
  ]);
  return response({
    ok: true,
    user: { id: user.id, email: user.email },
    csrf_token: session.csrf,
    email_verification_required: false,
    password_reset_available: false
  }, 200, headers);
}

async function authMe(request, env, cors) {
  const user = await currentUser(request, env);
  if (!user) return response({ authenticated: false }, 200, cors);
  const projects = await env.DB.prepare(
    "SELECT id, name, public_id, created_at FROM projects WHERE owner_user_id = ? AND archived_at IS NULL ORDER BY created_at ASC"
  ).bind(user.user_id).all();
  return response({
    authenticated: true,
    user: { id: user.user_id, email: user.email },
    projects: projects.results || [],
    csrf_token: getCookie(request, CSRF_COOKIE),
    email_verification_required: false,
    password_reset_available: false
  }, 200, cors);
}

async function authLogout(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    const tokenHash = await sha256(token);
    await env.DB.prepare(
      "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL"
    ).bind(new Date().toISOString(), tokenHash).run();
  }
  const headers = appendCookies(new Headers(cors), [
    sessionCookie("", 0),
    csrfCookie("", 0)
  ]);
  return response({ ok: true }, 200, headers);
}


async function requireOwnedProject(request, env, projectId, cors) {
  const user = await currentUser(request, env);
  if (!user) return { error: response({ error: "Authentication required" }, 401, cors) };
  if (!projectId || projectId.length > 100)
    return { error: response({ error: "Invalid project id" }, 400, cors) };
  const project = await env.DB.prepare(
    "SELECT id, name FROM projects WHERE id = ? AND owner_user_id = ? AND archived_at IS NULL LIMIT 1"
  ).bind(projectId, user.user_id).first();
  if (!project) return { error: response({ error: "Project not found" }, 404, cors) };
  return { user, project };
}

async function listProjectFeedback(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  const url = new URL(request.url);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 100)));
  const result = await env.DB.prepare(
    "SELECT id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at FROM feedback WHERE project_id = ? ORDER BY created_at DESC LIMIT ?"
  ).bind(access.project.id, limit).all();
  const attachmentResult = await env.DB.prepare(
    "SELECT id, feedback_id, content_type, byte_size, created_at FROM feedback_attachments WHERE project_id = ? ORDER BY created_at ASC"
  ).bind(access.project.id).all();
  const attachmentMap = new Map();
  for (const attachment of attachmentResult.results || []) {
    if (!attachmentMap.has(attachment.feedback_id)) attachmentMap.set(attachment.feedback_id, []);
    attachmentMap.get(attachment.feedback_id).push({
      id: attachment.id,
      content_type: attachment.content_type,
      byte_size: attachment.byte_size,
      created_at: attachment.created_at
    });
  }
  const items = (result.results || []).map(row => ({
    ...row,
    tags: (() => { try { return JSON.parse(row.tags_json || "[]"); } catch { return []; } })(),
    attachments: attachmentMap.get(row.id) || []
  }));
  return response({ ok: true, project: access.project, items }, 200, cors);
}

async function deleteProjectFeedback(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const id = typeof parsed.value.id === "string" ? parsed.value.id.trim() : "";
  if (!id || id.length > 100) return response({ error: "Invalid feedback id" }, 400, cors);
  const attachmentResult = await env.DB.prepare(
    "SELECT id, storage_key FROM feedback_attachments WHERE feedback_id = ? AND project_id = ?"
  ).bind(id, access.project.id).all();
  const attachments = attachmentResult.results || [];
  if (attachments.length && !env.ATTACHMENTS)
    return response({ error: "Image storage is unavailable; feedback was not deleted." }, 503, cors);
  if (attachments.length) {
    try { await env.ATTACHMENTS.delete(attachments.map(item => item.storage_key)); }
    catch { return response({ error: "Could not remove feedback attachments." }, 503, cors); }
  }
  const result = await env.DB.batch([
    env.DB.prepare("DELETE FROM feedback_attachments WHERE feedback_id = ? AND project_id = ?").bind(id, access.project.id),
    env.DB.prepare("DELETE FROM feedback WHERE id = ? AND project_id = ?").bind(id, access.project.id)
  ]);
  if (!result[1]?.meta || result[1].meta.changes < 1)
    return response({ error: "Feedback not found in this project" }, 404, cors);
  return response({ ok: true, id, deleted: true }, 200, cors);
}

export function sniffImageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 &&
      bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d &&
      bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a)
    return "image/png";
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP")
    return "image/webp";
  return "";
}

async function uploadFeedbackAttachments(request, env, cors, feedbackId) {
  if (!env.ATTACHMENTS)
    return response({ error: "Image storage is not configured yet." }, 503, cors);
  if (!requireBrowserOrigin(request, env))
    return response({ error: "Origin is not allowed" }, 403, cors);
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > 16 * 1024 * 1024)
    return response({ error: "Attachment request is too large" }, 413, cors);
  if (await rateLimited(request, env, "feedback-attachments", 10, 600))
    return response({ error: "Too many attachment uploads. Please try again later." }, 429, cors);

  const projectPublicId = new URL(request.url).searchParams.get("project_public_id") || "";
  if (!projectPublicId || projectPublicId.length > 100 || !feedbackId || feedbackId.length > 100)
    return response({ error: "Invalid project or feedback identifier" }, 400, cors);
  const feedback = await env.DB.prepare(
    "SELECT f.id, f.project_id FROM feedback f JOIN projects p ON p.id = f.project_id WHERE f.id = ? AND p.public_id = ? AND p.archived_at IS NULL LIMIT 1"
  ).bind(feedbackId, projectPublicId).first();
  if (!feedback) return response({ error: "Feedback not found in this project" }, 404, cors);

  let form;
  try { form = await request.formData(); }
  catch { return response({ error: "Invalid multipart upload" }, 400, cors); }
  const files = form.getAll("files").filter(value => value instanceof File);
  if (files.length < 1 || files.length > 3)
    return response({ error: "Choose between 1 and 3 images" }, 400, cors);
  if (files.some(file => file.size < 1 || file.size > 5 * 1024 * 1024))
    return response({ error: "Each image must be no larger than 5 MB" }, 413, cors);
  if (files.reduce((total, file) => total + file.size, 0) > 15 * 1024 * 1024)
    return response({ error: "Total image size must not exceed 15 MB" }, 413, cors);
  const existing = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM feedback_attachments WHERE feedback_id = ?"
  ).bind(feedbackId).first();
  if (Number(existing?.count || 0) + files.length > 3)
    return response({ error: "A feedback item can have no more than 3 images" }, 400, cors);

  const prepared = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = sniffImageType(bytes);
    if (!contentType || (file.type && file.type !== contentType))
      return response({ error: "Only valid JPEG, PNG, and WebP images are accepted" }, 415, cors);
    prepared.push({ bytes, contentType });
  }

  const stored = [];
  try {
    for (const item of prepared) {
      const id = crypto.randomUUID();
      const storageKey = feedback.project_id + "/" + feedbackId + "/" + id;
      await env.ATTACHMENTS.put(storageKey, item.bytes, {
        httpMetadata: { contentType: item.contentType, cacheControl: "private, no-store" }
      });
      stored.push({ id, storageKey, contentType: item.contentType, byteSize: item.bytes.byteLength });
    }
    const createdAt = new Date().toISOString();
    await env.DB.batch(stored.map(item => env.DB.prepare(
      "INSERT INTO feedback_attachments (id, project_id, feedback_id, storage_key, content_type, byte_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(item.id, feedback.project_id, feedbackId, item.storageKey, item.contentType, item.byteSize, createdAt)));
  } catch (error) {
    await Promise.all(stored.map(item => env.ATTACHMENTS.delete(item.storageKey).catch(() => {})));
    console.error("Attachment upload failed:", error?.message || "unknown error");
    return response({ error: "Could not save attachments" }, 500, cors);
  }

  return response({
    ok: true,
    attachments: stored.map(item => ({
      id: item.id,
      content_type: item.contentType,
      byte_size: item.byteSize
    }))
  }, 201, cors);
}

async function getProjectFeedbackAttachment(request, env, cors, projectId, feedbackId, attachmentId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (!env.ATTACHMENTS)
    return response({ error: "Image storage is not configured yet." }, 503, cors);
  const row = await env.DB.prepare(
    "SELECT a.storage_key, a.content_type FROM feedback_attachments a JOIN feedback f ON f.id = a.feedback_id AND f.project_id = a.project_id WHERE a.id = ? AND a.feedback_id = ? AND a.project_id = ? LIMIT 1"
  ).bind(attachmentId, feedbackId, access.project.id).first();
  if (!row) return response({ error: "Attachment not found" }, 404, cors);
  const object = await env.ATTACHMENTS.get(row.storage_key);
  if (!object) return response({ error: "Attachment not found" }, 404, cors);
  return new Response(object.body, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": row.content_type,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

async function updateProjectFeedback(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const body = parsed.value;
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
  const cleanTags = tags.map(tag => tag.trim());
  const result = await env.DB.prepare(
    "UPDATE feedback SET status = ?, priority = ?, tags_json = ? WHERE id = ? AND project_id = ?"
  ).bind(status, priority, JSON.stringify(cleanTags), id, access.project.id).run();
  if (!result.meta || result.meta.changes < 1)
    return response({ error: "Feedback not found in this project" }, 404, cors);
  return response({ ok: true, id, status, priority, tags: cleanTags }, 200, cors);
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

function validFeedbackEmail(value) {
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

  if (url.pathname === "/api/auth/register" && request.method === "POST")
    return authRegister(request, env, cors);
  if (url.pathname === "/api/auth/login" && request.method === "POST")
    return authLogin(request, env, cors);
  if (url.pathname === "/api/auth/me" && request.method === "GET")
    return authMe(request, env, cors);
  if (url.pathname === "/api/auth/logout" && request.method === "POST")
    return authLogout(request, env, cors);

  if (url.pathname === "/api/auth/export" && request.method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return response({ error: "Authentication required" }, 401, cors);
    const projectsResult = await env.DB.prepare(
      "SELECT id, name, public_id, created_at, updated_at, archived_at FROM projects WHERE owner_user_id = ? ORDER BY created_at ASC"
    ).bind(user.user_id).all();
    const projects = projectsResult.results || [];
    const feedbackResult = await env.DB.prepare(
      "SELECT f.id, f.project_id, p.name AS project_name, f.type, f.rating, f.text, f.email, f.page, f.tags_json, f.priority, f.status, f.created_at FROM feedback f JOIN projects p ON p.id = f.project_id WHERE p.owner_user_id = ? ORDER BY f.created_at ASC"
    ).bind(user.user_id).all();
    const feedback = (feedbackResult.results || []).map(row => {
      let tags = [];
      try { tags = JSON.parse(row.tags_json || "[]"); } catch {}
      return {
        id: row.id,
        project_id: row.project_id,
        project_name: row.project_name,
        type: row.type,
        rating: row.rating,
        text: row.text,
        email: row.email,
        page: row.page,
        tags,
        priority: row.priority,
        status: row.status,
        created_at: row.created_at
      };
    });
    const data = {
      format: "vibefeedback-account-export",
      version: 1,
      exported_at: new Date().toISOString(),
      account: { id: user.user_id, email: user.email },
      projects,
      feedback
    };
    return new Response(JSON.stringify(data, null, 2), {
      status: 200,
      headers: {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="vibefeedback-account-export.json"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  if (url.pathname === "/api/auth/account" && request.method === "DELETE") {
    if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
    if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
    const user = await currentUser(request, env);
    if (!user) return response({ error: "Authentication required" }, 401, cors);
    const parsed = await parseJson(request);
    if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
    const confirmationEmail = typeof parsed.value.confirmation_email === "string"
      ? parsed.value.confirmation_email.trim().toLowerCase() : "";
    if (!confirmationEmail || confirmationEmail !== String(user.email).toLowerCase())
      return response({ error: "Confirmation email does not match the account" }, 400, cors);
    const attachmentRows = await env.DB.prepare(
      "SELECT a.storage_key FROM feedback_attachments a JOIN projects p ON p.id = a.project_id WHERE p.owner_user_id = ?"
    ).bind(user.user_id).all();
    const attachmentKeys = (attachmentRows.results || []).map(item => item.storage_key);
    if (attachmentKeys.length && !env.ATTACHMENTS)
      return response({ error: "Image storage is unavailable; account was not deleted." }, 503, cors);
    if (attachmentKeys.length) {
      try { await env.ATTACHMENTS.delete(attachmentKeys); }
      catch { return response({ error: "Could not remove account attachments." }, 503, cors); }
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM feedback_attachments WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(user.user_id),
      env.DB.prepare("DELETE FROM feedback_idempotency WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(user.user_id),
      env.DB.prepare("DELETE FROM feedback WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(user.user_id),
      env.DB.prepare("DELETE FROM projects WHERE owner_user_id = ?").bind(user.user_id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.user_id),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.user_id)
    ]);
    const headers = appendCookies(new Headers(cors), [sessionCookie("", 0), csrfCookie("", 0)]);
    return response({ ok: true, account_deleted: true }, 200, headers);
  }

  const attachmentReadMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/feedback\/([^/]+)\/attachments\/([^/]+)$/);
  if (attachmentReadMatch && request.method === "GET")
    return getProjectFeedbackAttachment(
      request, env, cors,
      decodeURIComponent(attachmentReadMatch[1]),
      decodeURIComponent(attachmentReadMatch[2]),
      decodeURIComponent(attachmentReadMatch[3])
    );

  const attachmentUploadMatch = url.pathname.match(/^\/api\/feedback\/([^/]+)\/attachments$/);
  if (attachmentUploadMatch && request.method === "POST")
    return uploadFeedbackAttachments(request, env, cors, decodeURIComponent(attachmentUploadMatch[1]));

  const projectFeedbackMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/feedback$/);
  if (projectFeedbackMatch && request.method === "GET")
    return listProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));
  if (projectFeedbackMatch && request.method === "PATCH")
    return updateProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));
  if (projectFeedbackMatch && request.method === "DELETE")
    return deleteProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));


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
    if (!validFeedbackEmail(email)) return response({ error: "Invalid email address" }, 400, cors);

    let projectId = "default";
    const projectPublicId = typeof body.project_public_id === "string" ? body.project_public_id.trim() : "";
    if (projectPublicId) {
      if (projectPublicId.length > 100) return response({ error: "Invalid project identifier" }, 400, cors);
      const project = await env.DB.prepare(
        "SELECT id FROM projects WHERE public_id = ? AND archived_at IS NULL LIMIT 1"
      ).bind(projectPublicId).first();
      if (!project) return response({ error: "Project not found" }, 404, cors);
      projectId = project.id;
    }

    const page = typeof body.page === "string" ? body.page.slice(0, 200) : "";
    const { tags, priority } = classify(type, rating, text);
    const idempotencyKey = request.headers.get("Idempotency-Key") || "";

    if (idempotencyKey && (idempotencyKey.length < 16 || idempotencyKey.length > 128 ||
        !/^[A-Za-z0-9._~-]+$/.test(idempotencyKey))) {
      return response({ error: "Invalid Idempotency-Key" }, 400, cors);
    }

    const normalizedPayload = JSON.stringify({ project_id: projectId, type, rating, text, email, page });
    const payloadHash = await sha256(normalizedPayload);
    const keyHash = idempotencyKey ? await sha256("feedback:" + idempotencyKey) : "";
    const now = new Date();
    const createdAt = now.toISOString();

    // Return a prior result before rate limiting so safe retries do not consume the submission quota.
    if (keyHash) {
      const existing = await env.DB.prepare(
        "SELECT payload_hash, response_json, expires_at FROM feedback_idempotency WHERE project_id = ? AND key_hash = ? LIMIT 1"
      ).bind(projectId, keyHash).first();
      if (existing && existing.expires_at > createdAt) {
        if (existing.payload_hash !== payloadHash)
          return response({ error: "Idempotency key was already used with a different submission." }, 409, cors);
        let cached;
        try { cached = JSON.parse(existing.response_json); }
        catch { return response({ error: "Could not read saved submission result." }, 500, cors); }
        return response(cached, 201, cors);
      }
    }

    if (await rateLimited(request, env, "feedback", 20, 600))
      return response({ error: "Too many feedback submissions. Please try again later." }, 429, cors);

    const id = crypto.randomUUID();
    const resultBody = { ok: true, id, created_at: createdAt, tags, priority };

    try {
      if (!keyHash) {
        await env.DB.prepare(
          "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)"
        ).bind(id, projectId, type, rating, text, email, page, JSON.stringify(tags), priority, createdAt).run();
      } else {
        const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
        await env.DB.batch([
          env.DB.prepare("DELETE FROM feedback_idempotency WHERE expires_at <= ?").bind(createdAt),
          env.DB.prepare(
            "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ? WHERE NOT EXISTS (SELECT 1 FROM feedback_idempotency WHERE project_id = ? AND key_hash = ?)"
          ).bind(id, projectId, type, rating, text, email, page, JSON.stringify(tags), priority, createdAt, projectId, keyHash),
          env.DB.prepare(
            "INSERT OR IGNORE INTO feedback_idempotency (project_id, key_hash, payload_hash, feedback_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(projectId, keyHash, payloadHash, id, JSON.stringify(resultBody), createdAt, expiresAt)
        ]);
        const stored = await env.DB.prepare(
          "SELECT payload_hash, response_json FROM feedback_idempotency WHERE project_id = ? AND key_hash = ? LIMIT 1"
        ).bind(projectId, keyHash).first();
        if (!stored) throw new Error("Idempotency record was not stored");
        if (stored.payload_hash !== payloadHash)
          return response({ error: "Idempotency key was already used with a different submission." }, 409, cors);
        return response(JSON.parse(stored.response_json), 201, cors);
      }
    } catch (error) {
      console.error("Feedback save failed:", error?.message || "unknown error");
      return response({ error: "Could not save feedback" }, 500, cors);
    }

    return response(resultBody, 201, cors);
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
    catch (error) {
      console.error("Unhandled Worker error:", error?.message || "unknown error");
      return response({ error: "Internal server error" }, 500);
    }
  }
};
