import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const baseUrl = (process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const origin = process.env.VF_TEST_ORIGIN || "https://vibefeedback.pages.dev";
const email = `smoke-${randomUUID()}@example.test`;
const password = "Smoke-test-password-2026!";
const headers = { Origin: origin, "Content-Type": "application/json" };
let cookie = "";
let csrf = "";
let projectId = "";
let publicId = "";

function updateCookies(response) {
  const values = response.headers.getSetCookie();
  for (const value of values) {
    const pair = value.split(";", 1)[0];
    const name = pair.slice(0, pair.indexOf("="));
    const existing = cookie.split("; ").filter(Boolean).filter(item => !item.startsWith(name + "="));
    existing.push(pair);
    cookie = existing.join("; ");
  }
}

async function request(path, options = {}) {
  const response = await fetch(baseUrl + path, {
    ...options,
    headers: {
      ...headers,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.headers || {})
    }
  });
  updateCookies(response);
  return response;
}

async function json(response) {
  return response.json();
}

const health = await request("/api/health", { headers: { Origin: origin } });
assert.equal(health.status, 200, "health endpoint should respond");
assert.equal((await json(health)).ok, true);

const registration = await request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({ email, password })
});
assert.equal(registration.status, 201, "registration should create a test account");
const registrationBody = await json(registration);
assert.equal(registrationBody.ok, true);
assert.equal(registrationBody.user.email, email);
assert.equal(registrationBody.email_verification_required, false);
assert.ok(registrationBody.project?.id);
assert.ok(registrationBody.project?.public_id);
projectId = registrationBody.project.id;
publicId = registrationBody.project.public_id;
csrf = registrationBody.csrf_token;
assert.ok(csrf, "registration should return a CSRF token");
assert.ok(cookie.includes("__Host-vf_session="), "session cookie should be set");
assert.ok(cookie.includes("vf_csrf="), "CSRF cookie should be set");

const duplicate = await request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({ email, password })
});
assert.equal(duplicate.status, 409, "duplicate registration should be rejected");

const me = await request("/api/auth/me", { headers: { Origin: origin } });
assert.equal(me.status, 200);
const meBody = await json(me);
assert.equal(meBody.authenticated, true);
assert.equal(meBody.user.email, email);
assert.equal(meBody.projects.length, 1);

const feedback = await request("/api/feedback", {
  method: "POST",
  body: JSON.stringify({
    project_public_id: publicId,
    type: "idea",
    rating: 5,
    text: "PostgreSQL API smoke test feedback",
    email,
    page: "/smoke-test"
  })
});
assert.equal(feedback.status, 201, "feedback should be accepted for the new project");
const feedbackBody = await json(feedback);
assert.equal(feedbackBody.ok, true);
assert.ok(feedbackBody.id);

const projectFeedback = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  headers: { Origin: origin }
});
assert.equal(projectFeedback.status, 200);
const projectFeedbackBody = await json(projectFeedback);
assert.ok(projectFeedbackBody.items.some(item => item.id === feedbackBody.id));

const exportResponse = await request("/api/auth/export", { headers: { Origin: origin } });
assert.equal(exportResponse.status, 200);
const exportBody = await json(exportResponse);
assert.equal(exportBody.format, "vibefeedback-account-export");
assert.equal(exportBody.account.email, email);
assert.equal(exportBody.projects.length, 1);
assert.ok(exportBody.feedback.some(item => item.id === feedbackBody.id));

const logout = await request("/api/auth/logout", {
  method: "POST",
  headers: { Origin: origin, "X-CSRF-Token": csrf }
});
assert.equal(logout.status, 200);
assert.equal((await json(logout)).ok, true);
assert.equal((await json(await request("/api/auth/me", { headers: { Origin: origin } }))).authenticated, false);

const login = await request("/api/auth/login", {
  method: "POST",
  body: JSON.stringify({ email, password })
});
assert.equal(login.status, 200);
const loginBody = await json(login);
assert.equal(loginBody.ok, true);
csrf = loginBody.csrf_token;
assert.ok(csrf);

const deleteWithoutCsrf = await request("/api/auth/account", {
  method: "DELETE",
  body: JSON.stringify({ confirmation_email: email })
});
assert.equal(deleteWithoutCsrf.status, 403, "account deletion must require CSRF validation");

const deletion = await request("/api/auth/account", {
  method: "DELETE",
  headers: { Origin: origin, "X-CSRF-Token": csrf },
  body: JSON.stringify({ confirmation_email: email })
});
assert.equal(deletion.status, 200);
assert.equal((await json(deletion)).account_deleted, true);

const loginAfterDeletion = await request("/api/auth/login", {
  method: "POST",
  body: JSON.stringify({ email, password })
});
assert.equal(loginAfterDeletion.status, 401, "deleted account must no longer authenticate");

const deletedProject = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  headers: { Origin: origin }
});
assert.equal(deletedProject.status, 401, "deleted account must no longer access its project");

console.log("PostgreSQL API smoke test passed: health, registration, duplicate protection, session, feedback, export, logout/login, CSRF and account deletion.");
