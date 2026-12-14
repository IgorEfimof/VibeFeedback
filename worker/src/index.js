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
    const wildcard = value.match(/^(https?:\\/\\/)\\*\\.(.+)$/);
    if (wildcard) {
      const protocol = wildcard[1];
      const domain = wildcard[2];
      const host = origin.startsWith(protocol) ? origin.slice(protocol.length) : "";
      return Boolean(host && host.endsWith("." + domain) && host.length > domain.length + 1);
    }
    return false;
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CSRF-Token, Idempotency-Key, X-Customer-Thread-Token",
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

async function deriveCustomerToken(idempotencyKey, projectId, feedbackId) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(idempotencyKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const message = new TextEncoder().encode(
    "VibeFeedback/customer-thread-token/v1:" + projectId + ":" + feedbackId
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  let binary = "";
  for (const byte of signature) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function cacheIdempotencyResult(resultBody) {
  return {
    ok: resultBody.ok,
    id: resultBody.id,
    created_at: resultBody.created_at,
    tags: resultBody.tags,
    priority: resultBody.priority,
    customer_token_version: 2
  };
}

async function restoreIdempotencyResult(storedBody, idempotencyKey, projectId) {
  // Existing unexpired records from the previous release remain retry-compatible.
  if (typeof storedBody?.customer_token === "string") return storedBody;
  if (storedBody?.customer_token_version !== 2)
    throw new Error("Saved idempotency result has an unsupported token version");
  const customerToken = await deriveCustomerToken(idempotencyKey, projectId, storedBody.id);
  const { customer_token_version: ignoredVersion, ...safeBody } = storedBody;
  return { ...safeBody, customer_token: customerToken };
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
    "SELECT s.id AS session_id, s.user_id, s.expires_at, u.email, u.access_status, u.access_expires_at, u.max_projects FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL LIMIT 1"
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

  const maxBytes = 12000;
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && /^\\d+$/.test(contentLength) && Number(contentLength) > maxBytes)
    return { ok: false, error: "Request is too large" };

  let raw = "";
  let reader;
  try {
    reader = request.body?.getReader();
    if (reader) {
      const chunks = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          return { ok: false, error: "Request is too large" };
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder().decode(bytes);
    }
  } catch {
    try { await reader?.cancel(); } catch {}
    return { ok: false, error: "Invalid request body" };
  } finally {
    try { reader?.releaseLock(); } catch {}
  }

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
  const accessStatus = String(env.AUTO_ACTIVATE_SIGNUPS || "").toLowerCase() === "true" ? "active" : "pending";
  const maxProjects = accessStatus === "active" ? 50 : 1;
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, email, password_hash, password_salt, password_algorithm, password_iterations, password_hash_version, access_status, max_projects, created_at, updated_at) VALUES (?, ?, ?, ?, 'PBKDF2-SHA-256', ?, ?, ?, ?, ?, ?)"
      ).bind(userId, email, toBase64(hash), toBase64(salt), PASSWORD_ITERATIONS, PASSWORD_VERSION, accessStatus, maxProjects, now, now),
      env.DB.prepare(
        "INSERT INTO projects (id, owner_user_id, name, public_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(projectId, userId, "Мой первый проект", publicId, now, now),
      env.DB.prepare(
        "INSERT INTO project_members (project_id, user_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', ?)"
      ).bind(projectId, userId, now)
    ]);
    const session = await issueSession(userId, env);
    const headers = appendCookies(new Headers(cors), [
      sessionCookie(session.token),
      csrfCookie(session.csrf)
    ]);
    return response({
      ok: true,
      user: { id: userId, email },
      project: accessStatus === "active" ? { id: projectId, name: "Мой первый проект", public_id: publicId } : null,
      access: { status: accessStatus, active: accessStatus === "active", expires_at: null, max_projects: maxProjects },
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
  const accessActive = user.access_status === "active" && (!user.access_expires_at || user.access_expires_at > new Date().toISOString());
  const projects = accessActive ? await env.DB.prepare(
    "SELECT p.id, p.name, p.public_id, p.created_at, pm.role AS member_role FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.user_id = ? AND pm.status = 'active' AND p.archived_at IS NULL ORDER BY p.created_at ASC"
  ).bind(user.user_id).all() : { results: [] };
  return response({
    authenticated: true,
    user: { id: user.user_id, email: user.email },
    access: {
      status: user.access_status === "active" && !accessActive ? "expired" : user.access_status,
      active: accessActive,
      expires_at: user.access_expires_at || null,
      max_projects: Number(user.max_projects || 1)
    },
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


function accountAccessError(user, cors) {
  const active = user?.access_status === "active" && (!user.access_expires_at || user.access_expires_at > new Date().toISOString());
  return active ? null : response({
    error: user?.access_status === "active" ? "Access expired" : "Access is not enabled",
    code: user?.access_status === "active" ? "ACCESS_EXPIRED" : "ACCESS_PENDING",
    message: "Доступ к VibeFeedback пока не открыт. Дождитесь подключения программы разработчиком."
  }, 403, cors);
}

async function requireOwnedProject(request, env, projectId, cors) {
  const user = await currentUser(request, env);
  if (!user) return { error: response({ error: "Authentication required" }, 401, cors) };
  const accessError = accountAccessError(user, cors);
  if (accessError) return { error: accessError };
  if (!projectId || projectId.length > 100)
    return { error: response({ error: "Invalid project id" }, 400, cors) };
  const project = await env.DB.prepare(
    "SELECT p.id, p.name, p.owner_user_id, pm.role AS member_role FROM projects p JOIN project_members pm ON pm.project_id = p.id WHERE p.id = ? AND pm.user_id = ? AND pm.status = 'active' AND p.archived_at IS NULL LIMIT 1"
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
    "SELECT f.id, f.project_id, f.type, f.rating, f.text, f.email, f.page, f.tags_json, f.priority, f.status, f.created_at, f.assignee_user_id, u.email AS assignee_email, (SELECT COUNT(*) FROM feedback_replies r WHERE r.feedback_id = f.id) AS reply_count, (SELECT r.author_type FROM feedback_replies r WHERE r.feedback_id = f.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_reply_author_type FROM feedback f LEFT JOIN users u ON u.id = f.assignee_user_id WHERE f.project_id = ? ORDER BY f.created_at DESC LIMIT ?"
  ).bind(access.project.id, limit).all();
  const items = (result.results || []).map(row => ({
    ...row,
    tags: (() => { try { return JSON.parse(row.tags_json || "[]"); } catch { return []; } })()
  }));
  return response({ ok: true, project: access.project, items }, 200, cors);
}

async function listAccountInbox(request, env, cors) {
  const user = await currentUser(request, env);
  if (!user) return response({ error: "Authentication required" }, 401, cors);
  const accessError = accountAccessError(user, cors);
  if (accessError) return accessError;
  const url = new URL(request.url);
  const requestedLimit = Number(url.searchParams.get("limit") || 200);
  const limit = Number.isFinite(requestedLimit) ? Math.min(500, Math.max(1, Math.trunc(requestedLimit))) : 200;
  const result = await env.DB.prepare(
    "SELECT f.id, f.project_id, p.name AS project_name, f.type, f.rating, f.text, f.email, f.page, f.tags_json, f.priority, f.status, f.created_at, f.assignee_user_id, u.email AS assignee_email, (SELECT COUNT(*) FROM feedback_replies r WHERE r.feedback_id = f.id) AS reply_count, (SELECT r.author_type FROM feedback_replies r WHERE r.feedback_id = f.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_reply_author_type FROM feedback f JOIN projects p ON p.id = f.project_id JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ? AND pm.status = 'active' LEFT JOIN users u ON u.id = f.assignee_user_id WHERE p.archived_at IS NULL ORDER BY f.created_at DESC LIMIT ?"
  ).bind(user.user_id, limit).all();
  const items = (result.results || []).map(row => ({
    ...row,
    tags: (() => { try { return JSON.parse(row.tags_json || "[]"); } catch { return []; } })()
  }));
  return response({ ok: true, items }, 200, cors);
}

async function listPublicProjectFeed(request, env, cors, publicId) {
  // Public feeds are intentionally readable, but cap polling to protect Worker and D1 usage.
  if (await rateLimited(request, env, "public-project-feed-read", 60, 600))
    return response({ error: "Слишком много запросов к публичной ленте. Попробуйте позже." }, 429, cors);
  if (!publicId || publicId.length > 100) return response({ error: "Invalid project identifier" }, 400, cors);
  const project = await env.DB.prepare(
    "SELECT p.id, p.name FROM projects p JOIN users u ON u.id = p.owner_user_id WHERE p.public_id = ? AND p.archived_at IS NULL AND u.access_status = 'active' AND (u.access_expires_at IS NULL OR u.access_expires_at > ?) LIMIT 1"
  ).bind(publicId, new Date().toISOString()).first();
  if (!project) return response({ error: "Project not found" }, 404, cors);
  const requestedLimit = Number(new URL(request.url).searchParams.get("limit") || 50);
  const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.trunc(requestedLimit))) : 50;
  const postsResult = await env.DB.prepare(
    "SELECT id, type, text, created_at FROM feedback WHERE project_id = ? AND public_visible = 1 ORDER BY created_at DESC LIMIT ?"
  ).bind(project.id, limit).all();
  const posts = postsResult.results || [];
  const ids = posts.map(post => post.id);
  let repliesByFeedback = new Map();
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(",");
    const repliesResult = await env.DB.prepare(
      "SELECT feedback_id, id, author_label, message, created_at FROM feedback_replies WHERE public_visible = 1 AND feedback_id IN (" + placeholders + ") ORDER BY created_at ASC LIMIT 200"
    ).bind(...ids).all();
    for (const reply of repliesResult.results || []) {
      if (!repliesByFeedback.has(reply.feedback_id)) repliesByFeedback.set(reply.feedback_id, []);
      repliesByFeedback.get(reply.feedback_id).push({
        id: reply.id,
        author: reply.author_label || "Команда",
        message: reply.message,
        created_at: reply.created_at
      });
    }
  }
  return response({
    ok: true,
    project: { name: project.name },
    items: posts.map(post => ({
      id: post.id,
      type: post.type,
      text: post.text,
      created_at: post.created_at,
      replies: repliesByFeedback.get(post.id) || []
    }))
  }, 200, cors);
}

async function createPublicProjectPost(request, env, cors, publicId) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (await rateLimited(request, env, "public-project-post", 10, 600))
    return response({ error: "Слишком много сообщений. Попробуйте позже." }, 429, cors);
  if (!publicId || publicId.length > 100) return response({ error: "Invalid project identifier" }, 400, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const body = parsed.value;
  const type = VALID_TYPES.has(body.type) ? body.type : null;
  const message = typeof body.text === "string" ? body.text.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!type) return response({ error: "Invalid message category" }, 400, cors);
  if (message.length < 3 || message.length > 5000)
    return response({ error: "Сообщение должно содержать от 3 до 5000 символов." }, 400, cors);
  if (!validFeedbackEmail(email)) return response({ error: "Invalid email address" }, 400, cors);
  const project = await env.DB.prepare(
    "SELECT p.id FROM projects p JOIN users u ON u.id = p.owner_user_id WHERE p.public_id = ? AND p.archived_at IS NULL AND u.access_status = 'active' AND (u.access_expires_at IS NULL OR u.access_expires_at > ?) LIMIT 1"
  ).bind(publicId, new Date().toISOString()).first();
  if (!project) return response({ error: "Project not found" }, 404, cors);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const page = typeof body.page === "string" ? body.page.slice(0, 200) : "";
  const { tags, priority } = classify(type, null, message);
  try {
    await env.DB.prepare(
      "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at, public_visible) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'new', ?, 1)"
    ).bind(id, project.id, type, message, email, page, JSON.stringify(tags), priority, createdAt).run();
  } catch (error) {
    console.error("Public project post save failed:", error?.message || "unknown error");
    return response({ error: "Could not save message" }, 500, cors);
  }
  return response({
    ok: true,
    item: { id, type, text: message, created_at: createdAt, replies: [] }
  }, 201, cors);
}

async function listFeedbackReplies(request, env, cors, projectId, feedbackId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  const feedback = await env.DB.prepare(
    "SELECT id FROM feedback WHERE id = ? AND project_id = ? LIMIT 1"
  ).bind(feedbackId, access.project.id).first();
  if (!feedback) return response({ error: "Feedback not found in this project" }, 404, cors);
  const result = await env.DB.prepare(
    "SELECT id, author_type, author_label, message, created_at FROM feedback_replies WHERE feedback_id = ? ORDER BY created_at ASC LIMIT 200"
  ).bind(feedbackId).all();
  return response({ ok: true, replies: result.results || [] }, 200, cors);
}

async function createTeamReply(request, env, cors, projectId, feedbackId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const message = typeof parsed.value.message === "string" ? parsed.value.message.trim() : "";
  if (message.length < 1 || message.length > 4000)
    return response({ error: "Ответ должен содержать от 1 до 4000 символов." }, 400, cors);
  const feedback = await env.DB.prepare(
    "SELECT id, public_visible FROM feedback WHERE id = ? AND project_id = ? LIMIT 1"
  ).bind(feedbackId, access.project.id).first();
  if (!feedback) return response({ error: "Feedback not found in this project" }, 404, cors);
  const publicVisible = feedback.public_visible === 1 ? 1 : 0;
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO feedback_replies (id, feedback_id, project_id, author_type, author_user_id, author_label, message, created_at, public_visible) VALUES (?, ?, ?, 'team', ?, 'Команда', ?, ?, ?)"
  ).bind(id, feedbackId, access.project.id, access.user.user_id, message, createdAt, publicVisible).run();
  return response({ ok: true, reply: { id, author_type: "team", author_label: "Команда", message, created_at: createdAt } }, 201, cors);
}

async function getPublicFeedbackThread(request, env, cors) {
  // The thread token is a bearer credential. Limit reads as well as writes so
  // a leaked token cannot be used for unbounded polling or data extraction.
  if (await rateLimited(request, env, "customer-thread-read", 60, 600))
    return response({ error: "Слишком много запросов к переписке. Попробуйте позже." }, 429, cors);
  const token = request.headers.get("X-Customer-Thread-Token") || "";
  if (token.length < 30 || token.length > 100)
    return response({ error: "Ссылка на переписку недействительна." }, 404, cors);
  const tokenHash = await sha256(token);
  const feedback = await env.DB.prepare(
    "SELECT f.id, f.type, f.rating, f.text, f.created_at, p.name AS project_name FROM feedback f JOIN projects p ON p.id = f.project_id WHERE f.customer_token_hash = ? AND p.archived_at IS NULL LIMIT 1"
  ).bind(tokenHash).first();
  if (!feedback) return response({ error: "Переписка не найдена. Проверьте ссылку." }, 404, cors);
  const result = await env.DB.prepare(
    "SELECT author_type, author_label, message, created_at FROM feedback_replies WHERE feedback_id = ? ORDER BY created_at ASC LIMIT 200"
  ).bind(feedback.id).all();
  return response({
    ok: true,
    thread: {
      project_name: feedback.project_name,
      feedback: { type: feedback.type, rating: feedback.rating, text: feedback.text, created_at: feedback.created_at },
      replies: result.results || []
    }
  }, 200, cors);
}

async function createCustomerReply(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (await rateLimited(request, env, "customer-reply", 12, 600))
    return response({ error: "Слишком много сообщений. Попробуйте позже." }, 429, cors);
  const url = new URL(request.url);
  const token = request.headers.get("X-Customer-Thread-Token") || "";
  if (token.length < 30 || token.length > 100)
    return response({ error: "Ссылка на переписку недействительна." }, 404, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const message = typeof parsed.value.message === "string" ? parsed.value.message.trim() : "";
  if (message.length < 1 || message.length > 4000)
    return response({ error: "Сообщение должно содержать от 1 до 4000 символов." }, 400, cors);
  const tokenHash = await sha256(token);
  const feedback = await env.DB.prepare(
    "SELECT f.id, f.project_id FROM feedback f JOIN projects p ON p.id = f.project_id WHERE f.customer_token_hash = ? AND p.archived_at IS NULL LIMIT 1"
  ).bind(tokenHash).first();
  if (!feedback) return response({ error: "Переписка не найдена. Проверьте ссылку." }, 404, cors);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO feedback_replies (id, feedback_id, project_id, author_type, author_label, message, created_at) VALUES (?, ?, ?, 'customer', 'Клиент', ?, ?)"
  ).bind(id, feedback.id, feedback.project_id, message, createdAt).run();
  return response({ ok: true, reply: { id, author_type: "customer", author_label: "Клиент", message, created_at: createdAt } }, 201, cors);
}

async function listProjectMembers(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  const result = await env.DB.prepare(
    "SELECT pm.user_id, u.email, pm.role FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND pm.status = 'active' ORDER BY CASE pm.role WHEN 'owner' THEN 0 ELSE 1 END, u.email"
  ).bind(access.project.id).all();
  return response({
    ok: true,
    members: (result.results || []).map(member => ({
      user_id: member.user_id,
      email: member.email,
      role: member.role
    }))
  }, 200, cors);
}


async function createProjectInvitation(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (access.project.owner_user_id !== access.user.user_id)
    return response({ error: "Only the project owner can invite members." }, 403, cors);
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const token = randomToken(32);
  const tokenHash = await sha256(token);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO project_invitations (id, project_id, invited_by_user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), access.project.id, access.user.user_id, tokenHash, createdAt, expiresAt).run();
  const origin = request.headers.get("Origin");
  const inviteUrl = new URL("/?invite=" + encodeURIComponent(token), origin).toString();
  return response({ ok: true, invite_url: inviteUrl, expires_at: expiresAt }, 201, cors);
}

async function acceptProjectInvitation(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const user = await currentUser(request, env);
  if (!user) return response({ error: "Authentication required" }, 401, cors);
  const accessError = accountAccessError(user, cors);
  if (accessError) return accessError;
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const token = typeof parsed.value.token === "string" ? parsed.value.token.trim() : "";
  if (token.length < 30 || token.length > 100)
    return response({ error: "Invalid invitation link." }, 400, cors);
  const tokenHash = await sha256(token);
  const now = new Date().toISOString();
  const invitation = await env.DB.prepare(
    "SELECT id, project_id, expires_at, accepted_at FROM project_invitations WHERE token_hash = ? LIMIT 1"
  ).bind(tokenHash).first();
  if (!invitation || invitation.accepted_at || invitation.expires_at <= now)
    return response({ error: "Invitation link is invalid, expired, or already used." }, 410, cors);
  if (invitation.project_id.length > 100)
    return response({ error: "Invalid invitation link." }, 400, cors);
  const acceptedAt = new Date().toISOString();
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE project_invitations SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL AND expires_at > ?"
    ).bind(acceptedAt, invitation.id, acceptedAt),
    env.DB.prepare(
      "INSERT OR IGNORE INTO project_members (project_id, user_id, role, status, joined_at) SELECT project_id, ?, 'member', 'active', ? FROM project_invitations WHERE id = ? AND accepted_at = ?"
    ).bind(user.user_id, acceptedAt, invitation.id, acceptedAt)
  ]);
  if (!results[0]?.meta || results[0].meta.changes !== 1)
    return response({ error: "Invitation link is invalid, expired, or already used." }, 410, cors);
  const project = await env.DB.prepare(
    "SELECT id, name FROM projects WHERE id = ? LIMIT 1"
  ).bind(invitation.project_id).first();
  return response({ ok: true, project }, 200, cors);
}

async function deleteProjectFeedback(request, env, cors, projectId) {
  const access = await requireOwnedProject(request, env, projectId, cors);
  if (access.error) return access.error;
  if (access.project.owner_user_id !== access.user.user_id)
    return response({ error: "Only the project owner can delete feedback." }, 403, cors);
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const id = typeof parsed.value.id === "string" ? parsed.value.id.trim() : "";
  if (!id || id.length > 100) return response({ error: "Invalid feedback id" }, 400, cors);
  const result = await env.DB.prepare(
    "DELETE FROM feedback WHERE id = ? AND project_id = ?"
  ).bind(id, access.project.id).run();
  if (!result.meta || result.meta.changes < 1)
    return response({ error: "Feedback not found in this project" }, 404, cors);
  return response({ ok: true, id, deleted: true }, 200, cors);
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
  let assigneeUserId;
  const hasAssignee = Object.prototype.hasOwnProperty.call(body, "assignee_user_id");
  if (hasAssignee) {
    assigneeUserId = body.assignee_user_id === null || body.assignee_user_id === ""
      ? null : (typeof body.assignee_user_id === "string" ? body.assignee_user_id.trim() : "");
    if (assigneeUserId !== null) {
      if (!assigneeUserId || assigneeUserId.length > 100)
        return response({ error: "Invalid assignee" }, 400, cors);
      const membership = await env.DB.prepare(
        "SELECT 1 AS allowed FROM project_members WHERE project_id = ? AND user_id = ? AND status = 'active' LIMIT 1"
      ).bind(access.project.id, assigneeUserId).first();
      if (!membership) return response({ error: "Ответственный должен быть участником этого проекта." }, 400, cors);
    }
  }
  const result = hasAssignee
    ? await env.DB.prepare(
        "UPDATE feedback SET status = ?, priority = ?, tags_json = ?, assignee_user_id = ? WHERE id = ? AND project_id = ?"
      ).bind(status, priority, JSON.stringify(cleanTags), assigneeUserId, id, access.project.id).run()
    : await env.DB.prepare(
        "UPDATE feedback SET status = ?, priority = ?, tags_json = ? WHERE id = ? AND project_id = ?"
      ).bind(status, priority, JSON.stringify(cleanTags), id, access.project.id).run();
  if (!result.meta || result.meta.changes < 1)
    return response({ error: "Feedback not found in this project" }, 404, cors);
  return response({
    ok: true, id, status, priority, tags: cleanTags,
    ...(hasAssignee ? { assignee_user_id: assigneeUserId } : {})
  }, 200, cors);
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


async function createProject(request, env, cors) {
  if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
  if (!validCsrf(request)) return response({ error: "CSRF validation failed" }, 403, cors);
  const user = await currentUser(request, env);
  if (!user) return response({ error: "Authentication required" }, 401, cors);
  const accessError = accountAccessError(user, cors);
  if (accessError) return accessError;
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const name = typeof parsed.value.name === "string" ? parsed.value.name.trim() : "";
  if (name.length < 2 || name.length > 80)
    return response({ error: "Project name must contain 2–80 characters." }, 400, cors);
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM projects WHERE owner_user_id = ? AND archived_at IS NULL"
  ).bind(user.user_id).first();
  const projectLimit = Math.min(50, Math.max(1, Number(user.max_projects || 1)));
  if (Number(count?.total || 0) >= projectLimit)
    return response({ error: "The project limit (" + projectLimit + ") has been reached." }, 409, cors);
  const id = crypto.randomUUID();
  const publicId = randomToken(18);
  const now = new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, owner_user_id, name, public_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(id, user.user_id, name, publicId, now, now),
      env.DB.prepare(
        "INSERT INTO project_members (project_id, user_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', ?)"
      ).bind(id, user.user_id, now)
    ]);
    return response({ ok: true, project: { id, name, public_id: publicId, member_role: "owner" } }, 201, cors);
  } catch (error) {
    console.error("Project creation failed:", error?.message || "unknown error");
    return response({ error: "Could not create project." }, 500, cors);
  }
}

async function adminCustomers(request, env, cors) {
  const supplied = request.headers.get("Authorization") || "";
  if (!env.ADMIN_API_KEY || supplied !== "Bearer " + env.ADMIN_API_KEY)
    return response({ error: "Unauthorized" }, 401, cors);
  const result = await env.DB.prepare(
    "SELECT u.id, u.email, u.created_at, u.access_status, u.access_expires_at, u.max_projects, COUNT(p.id) AS project_count FROM users u LEFT JOIN projects p ON p.owner_user_id = u.id AND p.archived_at IS NULL WHERE u.disabled_at IS NULL GROUP BY u.id ORDER BY u.created_at DESC LIMIT 500"
  ).all();
  return response({ ok: true, customers: result.results || [] }, 200, cors);
}

async function updateCustomerAccess(request, env, cors, userId) {
  const supplied = request.headers.get("Authorization") || "";
  if (!env.ADMIN_API_KEY || supplied !== "Bearer " + env.ADMIN_API_KEY)
    return response({ error: "Unauthorized" }, 401, cors);
  if (!userId || userId.length > 100)
    return response({ error: "Invalid customer id" }, 400, cors);
  const parsed = await parseJson(request);
  if (!parsed.ok) return response({ error: parsed.error }, 400, cors);
  const body = parsed.value;
  const status = body.status;
  if (!["active", "pending", "suspended"].includes(status))
    return response({ error: "Status must be active, pending, or suspended." }, 400, cors);
  const hasExpiresAt = Object.prototype.hasOwnProperty.call(body, "expires_at");
  let expiresAt = null;
  if (hasExpiresAt && body.expires_at !== null && body.expires_at !== "") {
    const timestamp = Date.parse(body.expires_at);
    if (!Number.isFinite(timestamp)) return response({ error: "Invalid access expiration date." }, 400, cors);
    expiresAt = new Date(timestamp).toISOString();
    if (expiresAt <= new Date().toISOString()) return response({ error: "Expiration date must be in the future." }, 400, cors);
  }
  const maxProjects = body.max_projects === undefined ? null : Number(body.max_projects);
  if (maxProjects !== null && (!Number.isInteger(maxProjects) || maxProjects < 1 || maxProjects > 50))
    return response({ error: "max_projects must be an integer from 1 to 50." }, 400, cors);
  const projectName = body.project_name === undefined ? null : String(body.project_name).trim();
  if (projectName !== null && (projectName.length < 2 || projectName.length > 80))
    return response({ error: "project_name must contain 2–80 characters." }, 400, cors);
  const now = new Date().toISOString();
  const customer = await env.DB.prepare("SELECT id FROM users WHERE id = ? AND disabled_at IS NULL LIMIT 1").bind(userId).first();
  if (!customer) return response({ error: "Customer not found" }, 404, cors);
  const statements = [
    env.DB.prepare("UPDATE users SET access_status = ?, access_expires_at = CASE WHEN ? = 1 THEN ? ELSE access_expires_at END, max_projects = COALESCE(?, max_projects), access_granted_at = CASE WHEN ? = 'active' THEN COALESCE(access_granted_at, ?) ELSE access_granted_at END, access_updated_at = ? WHERE id = ?")
      .bind(status, hasExpiresAt ? 1 : 0, expiresAt, maxProjects, status, now, now, userId)
  ];
  if (projectName !== null) {
    statements.push(env.DB.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = (SELECT id FROM projects WHERE owner_user_id = ? AND archived_at IS NULL ORDER BY created_at ASC LIMIT 1)")
      .bind(projectName, now, userId));
  }
  await env.DB.batch(statements);
  return response({ ok: true, customer: { id: userId, access_status: status, access_expires_at: expiresAt, max_projects: maxProjects } }, 200, cors);
}

async function handle(request, env) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    if (!allowedOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
    return new Response(null, { status: 204, headers: cors });
  }
  if (!allowedOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);

  if (url.pathname === "/api/admin/customers" && request.method === "GET")
    return adminCustomers(request, env, cors);
  const customerAccessMatch = url.pathname.match(/^\/api\/admin\/customers\/([^/]+)\/access$/);
  if (customerAccessMatch && request.method === "PATCH")
    return updateCustomerAccess(request, env, cors, decodeURIComponent(customerAccessMatch[1]));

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

  if (url.pathname === "/api/projects" && request.method === "POST")
    return createProject(request, env, cors);

  if (url.pathname === "/api/account/inbox" && request.method === "GET")
    return listAccountInbox(request, env, cors);

  if (url.pathname === "/api/auth/export" && request.method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return response({ error: "Authentication required" }, 401, cors);
    const accessError = accountAccessError(user, cors);
    if (accessError) return accessError;
    const projectsResult = await env.DB.prepare(
      "SELECT id, name, public_id, created_at, updated_at, archived_at FROM projects WHERE owner_user_id = ? ORDER BY created_at ASC"
    ).bind(user.user_id).all();
    const projects = projectsResult.results || [];
    const feedbackResult = await env.DB.prepare(
      "SELECT f.id, f.project_id, p.name AS project_name, f.type, f.rating, f.text, f.email, f.page, f.tags_json, f.priority, f.status, f.assignee_user_id, f.created_at FROM feedback f JOIN projects p ON p.id = f.project_id WHERE p.owner_user_id = ? ORDER BY f.created_at ASC"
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
        assignee_user_id: row.assignee_user_id,
        created_at: row.created_at
      };
    });
    let replies = [];
    let projectMembers = [];
    let invitations = [];
    if (projects.length) {
      const repliesResult = await env.DB.prepare(
        `SELECT r.id, r.feedback_id, r.project_id, r.author_type, r.author_label, r.message, r.created_at
         FROM feedback_replies r
         JOIN projects p ON p.id = r.project_id
         WHERE p.owner_user_id = ?
         ORDER BY r.created_at ASC`
      ).bind(user.user_id).all();
      replies = repliesResult.results || [];
      const membersResult = await env.DB.prepare(
        `SELECT pm.project_id, pm.user_id, u.email, pm.role, pm.status, pm.joined_at
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
         JOIN projects p ON p.id = pm.project_id
         WHERE p.owner_user_id = ?
         ORDER BY pm.project_id, pm.joined_at ASC`
      ).bind(user.user_id).all();
      projectMembers = membersResult.results || [];
      const invitationsResult = await env.DB.prepare(
        `SELECT i.id, i.project_id, i.invited_by_user_id, i.created_at, i.expires_at, i.accepted_at
         FROM project_invitations i
         JOIN projects p ON p.id = i.project_id
         WHERE p.owner_user_id = ?
         ORDER BY i.created_at ASC`
      ).bind(user.user_id).all();
      invitations = invitationsResult.results || [];
    }
    const membershipsResult = await env.DB.prepare(
      "SELECT pm.project_id, p.name AS project_name, pm.role, pm.status, pm.joined_at FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.user_id = ? ORDER BY pm.joined_at ASC"
    ).bind(user.user_id).all();
    const data = {
      format: "vibefeedback-account-export",
      version: 2,
      exported_at: new Date().toISOString(),
      account: { id: user.user_id, email: user.email },
      projects,
      feedback,
      replies,
      project_members: projectMembers,
      project_invitations: invitations,
      memberships: membershipsResult.results || []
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
    await env.DB.batch([
      env.DB.prepare("DELETE FROM feedback_idempotency WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(user.user_id),
      env.DB.prepare("DELETE FROM feedback WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(user.user_id),
      env.DB.prepare("DELETE FROM projects WHERE owner_user_id = ?").bind(user.user_id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.user_id),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.user_id)
    ]);
    const headers = appendCookies(new Headers(cors), [sessionCookie("", 0), csrfCookie("", 0)]);
    return response({ ok: true, account_deleted: true }, 200, headers);
  }

  if (url.pathname === "/api/invitations/accept" && request.method === "POST")
    return acceptProjectInvitation(request, env, cors);

  const projectInvitationsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/invitations$/);
  if (projectInvitationsMatch && request.method === "POST")
    return createProjectInvitation(request, env, cors, decodeURIComponent(projectInvitationsMatch[1]));

  const projectMembersMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/members$/);
  if (projectMembersMatch && request.method === "GET")
    return listProjectMembers(request, env, cors, decodeURIComponent(projectMembersMatch[1]));

  const publicProjectFeedMatch = url.pathname.match(/^\/api\/public\/projects\/([^/]+)\/feed$/);
  if (publicProjectFeedMatch && request.method === "GET")
    return listPublicProjectFeed(request, env, cors, decodeURIComponent(publicProjectFeedMatch[1]));
  if (publicProjectFeedMatch && request.method === "POST")
    return createPublicProjectPost(request, env, cors, decodeURIComponent(publicProjectFeedMatch[1]));

  if (url.pathname === "/api/public/feedback-thread" && request.method === "GET")
    return getPublicFeedbackThread(request, env, cors);
  if (url.pathname === "/api/public/feedback-thread" && request.method === "POST")
    return createCustomerReply(request, env, cors);

  const projectReplyMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/feedback\/([^/]+)\/replies$/);
  if (projectReplyMatch && request.method === "GET")
    return listFeedbackReplies(request, env, cors, decodeURIComponent(projectReplyMatch[1]), decodeURIComponent(projectReplyMatch[2]));
  if (projectReplyMatch && request.method === "POST")
    return createTeamReply(request, env, cors, decodeURIComponent(projectReplyMatch[1]), decodeURIComponent(projectReplyMatch[2]));

  const projectFeedbackMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/feedback$/);
  if (projectFeedbackMatch && request.method === "GET")
    return listProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));
  if (projectFeedbackMatch && request.method === "PATCH")
    return updateProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));
  if (projectFeedbackMatch && request.method === "DELETE")
    return deleteProjectFeedback(request, env, cors, decodeURIComponent(projectFeedbackMatch[1]));


  if (url.pathname === "/api/feedback" && request.method === "POST") {
    // This is a browser-facing public form endpoint. Require a configured origin;
    // CORS alone is not authentication, but this blocks origin-less direct reuse.
    if (!requireBrowserOrigin(request, env)) return response({ error: "Origin is not allowed" }, 403, cors);
    // Read through the bounded JSON parser so chunked requests cannot bypass
    // the public endpoint's payload limit by omitting Content-Length.
    const parsed = await parseJson(request);
    if (!parsed.ok) {
      const tooLarge = parsed.error === "Request is too large";
      return response({ error: parsed.error }, tooLarge ? 413 : 400, cors);
    }
    const body = parsed.value;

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

    let projectId = "";
    const projectPublicId = typeof body.project_public_id === "string" ? body.project_public_id.trim() : "";
    if (!projectPublicId)
      return response({ error: "Project identifier is required." }, 400, cors);
    if (projectPublicId) {
      if (projectPublicId.length > 100) return response({ error: "Invalid project identifier" }, 400, cors);
      const project = await env.DB.prepare(
        "SELECT p.id FROM projects p JOIN users u ON u.id = p.owner_user_id WHERE p.public_id = ? AND p.archived_at IS NULL AND u.access_status = 'active' AND (u.access_expires_at IS NULL OR u.access_expires_at > ?) LIMIT 1"
      ).bind(projectPublicId, new Date().toISOString()).first();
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
        try {
          cached = await restoreIdempotencyResult(JSON.parse(existing.response_json), idempotencyKey, projectId);
        } catch (error) {
          console.error("Could not restore idempotency result:", error?.message || "unknown error");
          return response({ error: "Could not read saved submission result." }, 500, cors);
        }
        return response(cached, 201, cors);
      }
    }

    if (keyHash && !/^(?:fb_)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return response({ error: "New Idempotency-Key values must be random UUID v4 values." }, 400, cors);
    }

    if (await rateLimited(request, env, "feedback", 20, 600))
      return response({ error: "Too many feedback submissions. Please try again later." }, 429, cors);

    const id = crypto.randomUUID();
    const customerToken = keyHash ? await deriveCustomerToken(idempotencyKey, projectId, id) : randomToken(32);
    const customerTokenHash = await sha256(customerToken);
    const resultBody = { ok: true, id, created_at: createdAt, tags, priority, customer_token: customerToken };

    try {
      // Encrypt the bearer token before it can enter the persistent idempotency cache.
      const idempotencyBody = keyHash ? cacheIdempotencyResult(resultBody) : null;
      if (!keyHash) {
        await env.DB.prepare(
          "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at, customer_token_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)"
        ).bind(id, projectId, type, rating, text, email, page, JSON.stringify(tags), priority, createdAt, customerTokenHash).run();
      } else {
        const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
        await env.DB.batch([
          env.DB.prepare("DELETE FROM feedback_idempotency WHERE expires_at <= ?").bind(createdAt),
          env.DB.prepare(
            "INSERT INTO feedback (id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at, customer_token_hash) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ? WHERE NOT EXISTS (SELECT 1 FROM feedback_idempotency WHERE project_id = ? AND key_hash = ?)"
          ).bind(id, projectId, type, rating, text, email, page, JSON.stringify(tags), priority, createdAt, customerTokenHash, projectId, keyHash),
          env.DB.prepare(
            "INSERT OR IGNORE INTO feedback_idempotency (project_id, key_hash, payload_hash, feedback_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(projectId, keyHash, payloadHash, id, JSON.stringify(idempotencyBody), createdAt, expiresAt)
        ]);
        const stored = await env.DB.prepare(
          "SELECT payload_hash, response_json FROM feedback_idempotency WHERE project_id = ? AND key_hash = ? LIMIT 1"
        ).bind(projectId, keyHash).first();
        if (!stored) throw new Error("Idempotency record was not stored");
        if (stored.payload_hash !== payloadHash)
          return response({ error: "Idempotency key was already used with a different submission." }, 409, cors);
        const restored = await restoreIdempotencyResult(JSON.parse(stored.response_json), idempotencyKey, projectId);
        return response(restored, 201, cors);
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
      // Preserve CORS headers on unexpected failures so browser clients can
      // read the real HTTP status instead of reporting a misleading network error.
      const cors = corsHeaders(request, env);
      return response({ error: "Internal server error" }, 500, cors);
    }
  }
};
