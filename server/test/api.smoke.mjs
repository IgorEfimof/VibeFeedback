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

const rejectedOrigin = await request("/api/auth/register", {
  method: "POST",
  headers: { Origin: "https://evil.example" },
  body: JSON.stringify({ email: `origin-${randomUUID()}@example.test`, password })
});
assert.equal(rejectedOrigin.status, 403, "authentication must reject untrusted browser origins");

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

 
// The public feedback endpoint must enforce its per-IP rate limit on PostgreSQL.
for (let i = 0; i < 19; i++) {
  const repeated = await request("/api/feedback", {
    method: "POST",
    body: JSON.stringify({
      project_public_id: publicId,
      type: "question",
      text: `Rate-limit smoke test submission ${i + 2}`
    })
  });
  assert.equal(repeated.status, 201, "the first 20 feedback submissions should be accepted");
}
const rateLimitedFeedback = await request("/api/feedback", {
  method: "POST",
  body: JSON.stringify({
    project_public_id: publicId,
    type: "question",
    text: "This 21st submission should be rate limited"
  })
});
assert.equal(rateLimitedFeedback.status, 429, "feedback submission rate limit must be enforced");

const projectFeedback = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  headers: { Origin: origin }
});
assert.equal(projectFeedback.status, 200);
const projectFeedbackBody = await json(projectFeedback);
assert.ok(projectFeedbackBody.items.some(item => item.id === feedbackBody.id));

// Project feedback updates must require CSRF and persist normalized metadata.
const updatePayload = {
  id: feedbackBody.id,
  status: "progress",
  priority: "p1",
  tags: ["  Проверено  ", "PostgreSQL"]
};
const updateWithoutCsrf = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  method: "PATCH",
  body: JSON.stringify(updatePayload)
});
assert.equal(updateWithoutCsrf.status, 403, "project feedback updates must require CSRF");

const updateFeedback = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  method: "PATCH",
  headers: { Origin: origin, "X-CSRF-Token": csrf },
  body: JSON.stringify(updatePayload)
});
assert.equal(updateFeedback.status, 200, "owner should be able to update project feedback");
const updateBody = await json(updateFeedback);
assert.deepEqual(updateBody.tags, ["Проверено", "PostgreSQL"]);
assert.equal(updateBody.status, "progress");
assert.equal(updateBody.priority, "p1");

const updatedProjectFeedback = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  headers: { Origin: origin }
});
const updatedItems = (await json(updatedProjectFeedback)).items;
const updatedItem = updatedItems.find(item => item.id === feedbackBody.id);
assert.equal(updatedItem.status, "progress");
assert.equal(updatedItem.priority, "p1");
assert.deepEqual(updatedItem.tags, ["Проверено", "PostgreSQL"]);

// A second account must not be able to read or modify the first account's project.
const firstAccountCookie = cookie;
const firstAccountCsrf = csrf;
cookie = "";
csrf = "";
const secondEmail = `isolation-${randomUUID()}@example.test`;
const secondRegistration = await request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({ email: secondEmail, password })
});
assert.equal(secondRegistration.status, 201);
const secondBody = await json(secondRegistration);
const secondCsrf = secondBody.csrf_token;
const crossUserRead = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  headers: { Origin: origin }
});
assert.equal(crossUserRead.status, 404, "another account must not read a project it does not own");
const crossUserUpdate = await request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
  method: "PATCH",
  headers: { Origin: origin, "X-CSRF-Token": secondCsrf },
  body: JSON.stringify(updatePayload)
});
assert.equal(crossUserUpdate.status, 404, "another account must not update feedback in a project it does not own");
const secondDeletion = await request("/api/auth/account", {
  method: "DELETE",
  headers: { Origin: origin, "X-CSRF-Token": secondCsrf },
  body: JSON.stringify({ confirmation_email: secondEmail })
});
assert.equal(secondDeletion.status, 200, "second test account should be cleanly deleted");
cookie = firstAccountCookie;
csrf = firstAccountCsrf;

// Administrative feedback endpoints must not be accessible without the admin key.
const adminWithoutKey = await request("/api/feedback", { headers: { Origin: origin } });
assert.equal(adminWithoutKey.status, 401, "admin feedback endpoint must require an API key");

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

console.log("PostgreSQL API smoke test passed: health, origin protection, registration, duplicate protection, sessions, feedback create/update/rate limiting, CSRF, cross-user project isolation, admin authorization, export, logout/login and account deletion.");
