import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = process.env.VF_TEST_ORIGIN || "https://vibefeedback.pages.dev";
const email = `conversation-${randomUUID()}@example.com`;
let testIp = `198.51.100.${1 + (parseInt(randomUUID().slice(0, 2), 16) % 254)}`;
const password = "VibeFeedback-Conversation-Test-2026!";

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      "CF-Connecting-IP": testIp,
      ...(options.headers || {})
    }
  });
}

function cookiePair(response, name) {
  const value = response.headers.getSetCookie().find(item => item.startsWith(name + "="));
  assert.ok(value, `Expected ${name} cookie`);
  return value.split(";", 1)[0];
}

let auth;
let account;
try {
  const registration = await request("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(registration.status, 201, await registration.clone().text());
  account = await registration.json();
  auth = {
    cookie: cookiePair(registration, "__Host-vf_session") + "; " + cookiePair(registration, "vf_csrf"),
    csrf: cookiePair(registration, "vf_csrf").split("=", 2)[1]
  };

  const submission = await request("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_public_id: account.project.public_id,
      type: "question",
      rating: 4,
      text: "Can I receive a reply without sharing my email?",
      email: ""
    })
  });
  assert.equal(submission.status, 201, await submission.clone().text());
  const saved = await submission.json();
  assert.ok(saved.customer_token && saved.customer_token.length >= 40, "Submission must return a high-entropy private thread token");

  const publicUrl = "/api/public/feedback-thread";
  const customerTokenHeaders = { "X-Customer-Thread-Token": saved.customer_token };
  const threadPreflight = await request(publicUrl, {
    method: "OPTIONS",
    headers: {
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "x-customer-thread-token"
    }
  });
  assert.equal(threadPreflight.status, 204, "Customer token header must pass CORS preflight");
  assert.match(threadPreflight.headers.get("Access-Control-Allow-Headers") || "", /X-Customer-Thread-Token/i);
  const initialThread = await request(publicUrl, { headers: customerTokenHeaders });
  assert.equal(initialThread.status, 200);
  const initialBody = await initialThread.json();
  assert.equal(initialBody.thread.feedback.text, "Can I receive a reply without sharing my email?");
  assert.equal(initialBody.thread.replies.length, 0);

  // The initial read above is request 1; requests 2–60 must also be allowed.
  for (let index = 0; index < 59; index += 1) {
    const threadRead = await request(publicUrl, { headers: customerTokenHeaders });
    assert.equal(threadRead.status, 200, "The first 60 customer thread reads should be allowed");
  }
  const limitedThreadRead = await request(publicUrl, { headers: customerTokenHeaders });
  assert.equal(limitedThreadRead.status, 429, "The 61st customer thread read in a 10-minute window should be rate limited");
  assert.ok(!JSON.stringify(initialBody).includes(email), "Public thread must not expose customer email");

  const teamUrl = `/api/projects/${encodeURIComponent(account.project.id)}/feedback/${encodeURIComponent(saved.id)}/replies`;
  const missingCsrf = await request(teamUrl, {
    method: "POST",
    headers: { Cookie: auth.cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "This must be rejected without CSRF." })
  });
  assert.equal(missingCsrf.status, 403, "Team replies must require CSRF validation");

  const teamReply = await request(teamUrl, {
    method: "POST",
    headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Thank you! We will review this and get back to you here." })
  });
  assert.equal(teamReply.status, 201, await teamReply.clone().text());

  // The read-limit check intentionally exhausts this IP; use a fresh IP for the reply visibility check.
  testIp = `198.51.100.${1 + (parseInt(randomUUID().slice(0, 2), 16) % 254)}`;
  const customerView = await request(publicUrl, { headers: customerTokenHeaders });
  const customerViewBody = await customerView.json();
  assert.equal(customerView.status, 200);
  assert.equal(customerViewBody.thread.replies.length, 1);
  assert.equal(customerViewBody.thread.replies[0].author_type, "team");

  const customerReply = await request(publicUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...customerTokenHeaders },
    body: JSON.stringify({ message: "Thank you, I will wait for your update." })
  });
  assert.equal(customerReply.status, 201, await customerReply.clone().text());

  const teamView = await request(teamUrl, { headers: { Cookie: auth.cookie } });
  assert.equal(teamView.status, 200);
  const teamViewBody = await teamView.json();
  assert.equal(teamViewBody.replies.length, 2);
  assert.deepEqual(teamViewBody.replies.map(reply => reply.author_type), ["team", "customer"]);

  const backlog = await request(`/api/projects/${encodeURIComponent(account.project.id)}/feedback`, {
    headers: { Cookie: auth.cookie }
  });
  assert.equal(backlog.status, 200);
  const backlogBody = await backlog.json();
  assert.equal(backlogBody.items.find(item => item.id === saved.id).reply_count, 2,
    "Backlog must expose the current reply count for each feedback item");

  const deletion = await request(`/api/projects/${encodeURIComponent(account.project.id)}/feedback`, {
    method: "DELETE",
    headers: {
      Cookie: auth.cookie,
      "X-CSRF-Token": auth.csrf,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ id: saved.id })
  });
  assert.equal(deletion.status, 200, await deletion.clone().text());
  assert.equal((await deletion.json()).deleted, true, "Owner must be able to delete a feedback message");
  const backlogAfterDeletion = await request(`/api/projects/${encodeURIComponent(account.project.id)}/feedback`, {
    headers: { Cookie: auth.cookie }
  });
  assert.equal(backlogAfterDeletion.status, 200);
  const backlogAfterDeletionBody = await backlogAfterDeletion.json();
  assert.ok(!backlogAfterDeletionBody.items.some(item => item.id === saved.id),
    "Deleted feedback must no longer appear in the project backlog");

  const invalidToken = await request("/api/public/feedback-thread", {
    headers: { "X-Customer-Thread-Token": "not-a-valid-secret" }
  });
  assert.equal(invalidToken.status, 404, "Invalid private thread tokens must not reveal feedback");
} finally {
  if (account && auth) {
    const deletion = await request("/api/auth/account", {
      method: "DELETE",
      headers: {
        Cookie: auth.cookie,
        "X-CSRF-Token": auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ confirmation_email: email })
    });
    assert.equal(deletion.status, 200, `Test account cleanup should succeed: ${await deletion.clone().text()}`);
  }
}

console.log("Conversation smoke test passed: private token access, CSRF-protected team replies, customer follow-ups, and thread privacy.");
