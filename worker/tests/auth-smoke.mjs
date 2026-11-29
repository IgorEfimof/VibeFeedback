import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = "https://vibefeedback.pages.dev";
const email = `smoke-${randomUUID()}@example.com`;
const password = "VibeFeedback-Test-2026!";

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      ...(options.headers || {})
    }
  });
}

function cookiePair(response, name) {
  const values = response.headers.getSetCookie();
  const value = values.find(item => item.startsWith(name + "="));
  assert.ok(value, `Expected ${name} cookie`);
  return value.split(";", 1)[0];
}

function authCookies(response) {
  const session = cookiePair(response, "__Host-vf_session");
  const csrf = cookiePair(response, "vf_csrf");
  const all = response.headers.getSetCookie();
  const sessionHeader = all.find(item => item.startsWith("__Host-vf_session="));
  const csrfHeader = all.find(item => item.startsWith("vf_csrf="));
  assert.match(sessionHeader, /HttpOnly/i);
  assert.match(sessionHeader, /Secure/i);
  assert.match(sessionHeader, /SameSite=Lax/i);
  assert.match(sessionHeader, /Path=\//i);
  assert.match(csrfHeader, /Secure/i);
  assert.match(csrfHeader, /SameSite=Strict/i);
  return { cookie: session + "; " + csrf, csrf: csrf.split("=", 2)[1] };
}

const health = await request("/api/health");
assert.equal(health.status, 200, "Worker health endpoint should respond");
assert.equal((await health.json()).ok, true);

const registration = await request("/api/auth/register", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password })
});
assert.equal(registration.status, 201, `Registration should create an account: ${await registration.clone().text()}`);
const registrationBody = await registration.json();
assert.equal(registrationBody.user.email, email);
assert.equal(registrationBody.email_verification_required, false);
assert.equal(registrationBody.password_reset_available, false);
const registeredAuth = authCookies(registration);

const duplicate = await request("/api/auth/register", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: email.toUpperCase(), password })
});
assert.equal(duplicate.status, 409, "Duplicate email should be rejected");

const me = await request("/api/auth/me", {
  headers: { Cookie: registeredAuth.cookie }
});
assert.equal(me.status, 200);
const meBody = await me.json();
assert.equal(meBody.authenticated, true);
assert.equal(meBody.user.email, email);
assert.equal(meBody.projects.length, 1, "A new account should receive its first project");

const logout = await request("/api/auth/logout", {
  method: "POST",
  headers: {
    Cookie: registeredAuth.cookie,
    "X-CSRF-Token": registeredAuth.csrf
  }
});
assert.equal(logout.status, 200, "Logout should succeed with a valid CSRF token");

const afterLogout = await request("/api/auth/me", {
  headers: { Cookie: registeredAuth.cookie }
});
assert.equal((await afterLogout.json()).authenticated, false, "Revoked session must no longer authenticate");

const badLogin = await request("/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password: "incorrect-password" })
});
assert.equal(badLogin.status, 401, "Incorrect password must be rejected");

const login = await request("/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password })
});
assert.equal(login.status, 200, "Correct credentials should sign in");
const loginAuth = authCookies(login);

const signedIn = await request("/api/auth/me", {
  headers: { Cookie: loginAuth.cookie }
});
assert.equal((await signedIn.json()).authenticated, true, "New login session should authenticate");

const feedbackResponse = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    project_public_id: meBody.projects[0].public_id,
    type: "bug",
    rating: 1,
    text: "Не работает оплата после нажатия кнопки"
  })
});
assert.equal(feedbackResponse.status, 201, `Feedback should be saved: ${await feedbackResponse.clone().text()}`);
const feedbackBody = await feedbackResponse.json();
assert.equal(feedbackBody.ok, true);
assert.ok(["rules", "llm"].includes(feedbackBody.classification_source));
assert.equal(typeof feedbackBody.ai_category, "string");
assert.ok(Array.isArray(feedbackBody.tags));
assert.ok(["p0", "p1", "p2", "p3"].includes(feedbackBody.priority));

const backlog = await request("/api/projects/" + encodeURIComponent(meBody.projects[0].id) + "/feedback", {
  headers: { Cookie: loginAuth.cookie }
});
assert.equal(backlog.status, 200, "Personal backlog should return the new feedback");
const backlogBody = await backlog.json();
assert.equal(backlogBody.items.length, 1);
assert.equal(backlogBody.items[0].id, feedbackBody.id);
assert.equal(backlogBody.items[0].classification_source, feedbackBody.classification_source);
assert.equal(backlogBody.items[0].ai_category, feedbackBody.ai_category);

console.log("Smoke test passed: auth lifecycle, feedback submission, classification metadata, and personal backlog.");
