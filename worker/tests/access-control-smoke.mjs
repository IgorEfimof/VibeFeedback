import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8788";
const origin = process.env.VF_TEST_ORIGIN || "https://vibefeedback.pages.dev";
const adminKey = process.env.VF_TEST_ADMIN_API_KEY || "local-test-key";
const email = "access-" + randomUUID() + "@example.com";
const password = "VibeFeedback-Access-Test-2026!";

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      "CF-Connecting-IP": "198.51.100.40",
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
  return cookiePair(response, "__Host-vf_session") + "; " + cookiePair(response, "vf_csrf");
}

const registration = await request("/api/auth/register", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password })
});
assert.equal(registration.status, 201, "New customer should be able to create an account");
const registrationBody = await registration.json();
assert.equal(registrationBody.access.status, "pending");
assert.equal(registrationBody.access.active, false);
assert.equal(registrationBody.project, null, "Pending customers must not receive a usable project identifier");
const cookie = authCookies(registration);
const csrf = cookie.split("; ").find(value => value.startsWith("vf_csrf=")).slice("vf_csrf=".length);

const pendingMe = await request("/api/auth/me", { headers: { Cookie: cookie } });
const pendingBody = await pendingMe.json();
assert.equal(pendingBody.access.status, "pending");
assert.equal(pendingBody.access.active, false);
assert.equal(pendingBody.projects.length, 0, "Pending customer must not see workspace projects");

const pendingInbox = await request("/api/account/inbox", { headers: { Cookie: cookie } });
assert.equal(pendingInbox.status, 403, "Pending customer must not use the workspace inbox");

const unscopedFeedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({ type: "idea", rating: 5, text: "An unscoped submission must not enter the shared default backlog" })
});
assert.equal(unscopedFeedback.status, 400, "Public feedback must always be scoped to a specific project");

const pendingProjectCreate = await request("/api/projects", {
  method: "POST",
  headers: { Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Blocked project" })
});
assert.equal(pendingProjectCreate.status, 403, "Pending customer must not create projects");

const unauthorizedAdmin = await request("/api/admin/customers", {
  headers: { Authorization: "Bearer wrong-key" }
});
assert.equal(unauthorizedAdmin.status, 401, "Incorrect admin key must be rejected");

const customerList = await request("/api/admin/customers", {
  headers: { Authorization: "Bearer " + adminKey }
});
assert.equal(customerList.status, 200, "Valid admin key should list customers");
const customer = (await customerList.json()).customers.find(item => item.email === email);
assert.ok(customer, "Newly registered customer should appear in administration");

const activate = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active", max_projects: 1, project_name: "Customer's first program" })
});
assert.equal(activate.status, 200, "Admin should be able to activate a customer: " + await activate.clone().text());

const activeMe = await request("/api/auth/me", { headers: { Cookie: cookie } });
const activeBody = await activeMe.json();
assert.equal(activeBody.access.active, true);
assert.equal(activeBody.projects.length, 1);
assert.equal(activeBody.projects[0].name, "Customer's first program");

const projectLimit = await request("/api/projects", {
  method: "POST",
  headers: { Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Second program must be blocked" })
});
assert.equal(projectLimit.status, 409, "Server must enforce the customer's one-project plan");

const publicId = activeBody.projects[0].public_id;
const feedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({
    project_public_id: publicId,
    type: "idea",
    rating: 5,
    text: "A message submitted while access is active"
  })
});
assert.equal(feedback.status, 201, "Active customer project should accept public feedback");

const expiry = new Date(Date.now() + 2500).toISOString();
const setExpiry = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active", expires_at: expiry })
});
assert.equal(setExpiry.status, 200, "Admin should be able to set a subscription expiration date");
await new Promise(resolve => setTimeout(resolve, 2700));
const expiredMe = await request("/api/auth/me", { headers: { Cookie: cookie } });
const expiredBody = await expiredMe.json();
assert.equal(expiredBody.access.status, "expired", "Expired subscriptions must be reported accurately");
assert.equal(expiredBody.access.active, false);
const expiredInbox = await request("/api/account/inbox", { headers: { Cookie: cookie } });
assert.equal(expiredInbox.status, 403, "Expired customers must lose workspace access");
const expiredFeed = await request("/api/public/projects/" + encodeURIComponent(publicId) + "/feed");
assert.equal(expiredFeed.status, 404, "Expired customer's public feed must stop serving");

const reactivate = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active", expires_at: null })
});
assert.equal(reactivate.status, 200, "Admin should be able to renew an expired subscription");

const shortAccess = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active", expires_at: new Date(Date.now() + 1800).toISOString() })
});
assert.equal(shortAccess.status, 200, "Admin should be able to set a future expiration date");
await new Promise(resolve => setTimeout(resolve, 2200));
const expiredMe = await request("/api/auth/me", { headers: { Cookie: cookie } });
const expiredBody = await expiredMe.json();
assert.equal(expiredBody.access.status, "expired", "Expired access must be reflected in the account session");
assert.equal(expiredBody.access.active, false);
const expiredInbox = await request("/api/account/inbox", { headers: { Cookie: cookie } });
assert.equal(expiredInbox.status, 403, "Expired customer must lose workspace access");

const renew = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active", expires_at: null })
});
assert.equal(renew.status, 200, "Admin should be able to renew access without an expiration date");
const renewedMe = await request("/api/auth/me", { headers: { Cookie: cookie } });
assert.equal((await renewedMe.json()).access.active, true, "Renewed customer access should become active again");

const suspend = await request("/api/admin/customers/" + encodeURIComponent(customer.id) + "/access", {
  method: "PATCH",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: JSON.stringify({ status: "suspended" })
});
assert.equal(suspend.status, 200, "Admin should be able to suspend access");

const suspendedInbox = await request("/api/account/inbox", { headers: { Cookie: cookie } });
assert.equal(suspendedInbox.status, 403, "Suspended customer must lose workspace access");
const suspendedFeed = await request("/api/public/projects/" + encodeURIComponent(publicId) + "/feed");
assert.equal(suspendedFeed.status, 404, "Suspended customer's public feed must stop serving");
const suspendedSubmission = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({
    project_public_id: publicId,
    type: "idea",
    rating: 5,
    text: "This message must be rejected after suspension"
  })
});
assert.equal(suspendedSubmission.status, 404, "Suspended customer's public form must stop accepting feedback");

console.log("Access-control smoke test passed: pending signup, admin activation, project quota, public form, expiry, and suspension.");
