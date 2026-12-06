import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = process.env.VF_TEST_ORIGIN || "https://igorefimof.github.io";
const email = "feed-" + randomUUID() + "@example.com";
const password = "VibeFeedback-Public-Feed-Test-2026!";
let ip = "198.51.100.31";
async function request(path, options = {}) {
  return fetch(base + path, { ...options, headers: { Origin: origin, "CF-Connecting-IP": ip, ...(options.headers || {}) } });
}
function cookiePair(response, name) {
  const value = response.headers.getSetCookie().find(item => item.startsWith(name + "="));
  assert.ok(value, "Expected " + name + " cookie");
  return value.split(";", 1)[0];
}
const registration = await request("/api/auth/register", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password })
});
assert.equal(registration.status, 201, await registration.clone().text());
const account = await registration.json();
const cookie = cookiePair(registration, "__Host-vf_session") + "; " + cookiePair(registration, "vf_csrf");
const csrf = cookiePair(registration, "vf_csrf").split("=", 2)[1];
const path = "/api/public/projects/" + encodeURIComponent(account.project.public_id) + "/feed";
const created = await request(path, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ type: "idea", text: "Please add a batch export option.", email })
});
assert.equal(created.status, 201, await created.clone().text());
const saved = await created.json();
assert.ok(!JSON.stringify(saved).includes(email), "Post response must not expose email");
const feed = await request(path);
assert.equal(feed.status, 200);
const feedBody = await feed.json();
assert.equal(feedBody.items.length, 1);
assert.ok(!JSON.stringify(feedBody).includes(email), "Public feed must not expose email");
assert.deepEqual(Object.keys(feedBody.items[0]).sort(), ["created_at", "id", "replies", "text", "type"]);
const replyPath = "/api/projects/" + encodeURIComponent(account.project.id) + "/feedback/" + encodeURIComponent(saved.item.id) + "/replies";
const reply = await request(replyPath, {
  method: "POST", headers: { Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ message: "Thanks! We will review this suggestion." })
});
assert.equal(reply.status, 201, await reply.clone().text());
const updated = await (await request(path)).json();
assert.equal(updated.items[0].replies.length, 1);
assert.equal(updated.items[0].replies[0].author, "Команда");
assert.ok(!JSON.stringify(updated).includes(email), "Public replies must not expose email");
const invalid = await request(path, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ type: "idea", text: "x" })
});
assert.equal(invalid.status, 400);

// The public feed remains readable, but repeated polling is capped per source IP.
let lastFeedResponse;
for (let i = 0; i < 58; i++) lastFeedResponse = await request(path);
assert.equal(lastFeedResponse.status, 200);
const limitedFeed = await request(path);
assert.equal(limitedFeed.status, 429, "The 61st public feed read in a 10-minute window must be rate limited");

// The legacy public submission route must be called from an explicitly allowed browser origin.
const originless = await fetch(base + "/api/feedback", {
  method: "POST",
  headers: { "CF-Connecting-IP": "198.51.100.32", "Content-Type": "application/json" },
  body: JSON.stringify({ project_public_id: account.project.public_id, type: "idea", text: "Origin-less request" })
});
assert.equal(originless.status, 403, "Origin-less direct submissions must be rejected");

console.log("Public project feed and API guardrail smoke test passed.");
