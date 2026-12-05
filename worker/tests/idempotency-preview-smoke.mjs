import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "https://vibefeedback-api-preview.rromanov2023.workers.dev";
const origin = process.env.VF_TEST_ORIGIN;
if (!origin) throw new Error("VF_TEST_ORIGIN must be set to the preview Pages origin");
const email = `idempotency-${randomUUID()}@example.com`;
const password = "VibeFeedback-Preview-Test-2026!";
let authCookie = "";
let csrfToken = "";
let registered = false;

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      ...(authCookie ? { Cookie: authCookie } : {}),
      ...(options.headers || {})
    }
  });
}

try {
  const registration = await request("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(registration.status, 201, `Preview account registration failed: ${await registration.clone().text()}`);
  registered = true;
  const registrationBody = await registration.json();
  csrfToken = registrationBody.csrf_token;
  const cookies = registration.headers.getSetCookie();
  const session = cookies.find(value => value.startsWith("__Host-vf_session="));
  const csrf = cookies.find(value => value.startsWith("vf_csrf="));
  assert.ok(session && csrf, "Registration must issue session and CSRF cookies");
  authCookie = [session, csrf].map(value => value.split(";", 1)[0]).join("; ");

  const key = randomUUID();
  const payload = {
    project_public_id: registrationBody.project.public_id,
    type: "idea",
    rating: 5,
    text: "Preview idempotency encryption smoke test"
  };
  const first = await request("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload)
  });
  assert.equal(first.status, 201, `First preview submission failed: ${await first.clone().text()}`);
  const firstBody = await first.json();
  assert.ok(firstBody.customer_token, "First response must include the customer thread token");

  const retry = await request("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload)
  });
  assert.equal(retry.status, 201, `Preview retry failed: ${await retry.clone().text()}`);
  const retryBody = await retry.json();
  assert.equal(retryBody.id, firstBody.id, "Retry must return the original feedback ID");
  assert.equal(retryBody.customer_token, firstBody.customer_token, "Preview must decrypt and return the exact original customer token");
  console.log("Preview idempotency encryption smoke test passed.");
} finally {
  if (registered) {
    const deletion = await request("/api/auth/account", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken
      },
      body: JSON.stringify({ confirmation_email: email })
    });
    assert.equal(deletion.status, 200, `Preview test account cleanup failed: ${await deletion.text()}`);
  }
}
