import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = process.env.VF_TEST_ORIGIN || "https://vibefeedback.pages.dev";
const email = `smoke-${randomUUID()}@example.com`;
const password = "VibeFeedback-Test-2026!";

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      "CF-Connecting-IP": "198.51.100.10",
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

const unauthenticatedCustomerList = await request("/api/admin/customers");
assert.equal(unauthenticatedCustomerList.status, 401, "Customer administration must require the server-side admin key");
const unauthenticatedAccessChange = await request("/api/admin/customers/not-a-real-id/access", {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ status: "active" })
});
assert.equal(unauthenticatedAccessChange.status, 401, "Access changes must reject requests without the admin key");

const oversizedFeedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    type: "idea",
    rating: 5,
    text: "x".repeat(13000)
  })
});
assert.equal(oversizedFeedback.status, 413, "Public feedback must reject oversized JSON bodies");

const chunkedOversizedFeedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({
        type: "idea",
        rating: 5,
        text: "x".repeat(13000)
      })));
      controller.close();
    }
  }),
  duplex: "half"
});
assert.equal(chunkedOversizedFeedback.status, 413, "Public feedback must reject oversized chunked bodies without Content-Length");

const unauthenticatedExport = await request("/api/auth/export");
assert.equal(unauthenticatedExport.status, 401, "Data export must require authentication");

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
assert.equal(registrationBody.access.active, true, "Local smoke tests explicitly run with AUTO_ACTIVATE_SIGNUPS enabled");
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

const firstIdempotencyKey = randomUUID();
const firstPayload = {
  project_public_id: meBody.projects[0].public_id,
  type: "idea",
  rating: 4,
  text: "Smoke-test feedback submission number 2"
};
const firstSubmission = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": firstIdempotencyKey },
  body: JSON.stringify(firstPayload)
});
assert.equal(firstSubmission.status, 201);
const firstSubmissionBody = await firstSubmission.json();

const repeatedSubmission = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": firstIdempotencyKey },
  body: JSON.stringify(firstPayload)
});
assert.equal(repeatedSubmission.status, 201, "A retry with the same key should return the original success");
const repeatedSubmissionBody = await repeatedSubmission.json();
assert.equal(repeatedSubmissionBody.id, firstSubmissionBody.id, "A retry must return the original feedback ID");
assert.equal(repeatedSubmissionBody.customer_token, firstSubmissionBody.customer_token, "A retry must restore the exact original customer thread token");
assert.ok(firstSubmissionBody.customer_token, "A successful feedback submission must return its customer thread token");

const conflictingRetry = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": firstIdempotencyKey },
  body: JSON.stringify({ ...firstPayload, text: "Different payload using the same key" })
});
assert.equal(conflictingRetry.status, 409, "Reusing a key with a different payload must be rejected");

const weakIdempotencyKey = "legacy_" + randomUUID().slice(0, 12);
const weakKeySubmission = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": weakIdempotencyKey },
  body: JSON.stringify({ ...firstPayload, text: "Weak idempotency keys must not create bearer tokens" })
});
assert.equal(weakKeySubmission.status, 400, "New submissions must reject non-random legacy idempotency keys");

const secondProjectResponse = await request("/api/projects", {
  method: "POST",
  headers: { Cookie: loginAuth.cookie, "X-CSRF-Token": loginAuth.csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Second smoke-test program" })
});
assert.equal(secondProjectResponse.status, 201, "An account should be able to create a second program");
const secondProject = (await secondProjectResponse.json()).project;
const secondProjectSubmission = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({
    project_public_id: secondProject.public_id,
    type: "question",
    rating: null,
    text: "Feedback belonging only to the second program"
  })
});
assert.equal(secondProjectSubmission.status, 201, "Feedback should be accepted for the second program");

for (let index = 2; index < 20; index += 1) {
  const accepted = await request("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      project_public_id: meBody.projects[0].public_id,
      type: "idea",
      rating: 4,
      text: "Smoke-test feedback submission number " + (index + 2)
    })
  });
  assert.equal(accepted.status, 201, "Feedback rate limit should allow the first 20 submissions");
}
const rateLimitedFeedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({
    project_public_id: meBody.projects[0].public_id,
    type: "idea",
    rating: 4,
    text: "This 21st feedback submission should be rate limited"
  })
});
assert.equal(rateLimitedFeedback.status, 429, "The 21st feedback submission in a 10-minute window should be rate limited");

// Create real conversation records so export assertions verify data, not only empty arrays.
const teamReply = await request("/api/projects/" + meBody.projects[0].id + "/feedback/" + firstSubmissionBody.id + "/replies", {
  method: "POST",
  headers: { Cookie: loginAuth.cookie, "X-CSRF-Token": loginAuth.csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ message: "Smoke-test team reply included in export" })
});
assert.equal(teamReply.status, 201, "Team reply should be created: " + await teamReply.clone().text());

const customerReply = await request("/api/public/feedback-thread", {
  method: "POST",
  headers: { "X-Customer-Thread-Token": firstSubmissionBody.customer_token, "Content-Type": "application/json" },
  body: JSON.stringify({ message: "Smoke-test customer reply included in export" })
});
assert.equal(customerReply.status, 201, "Customer reply should be created: " + await customerReply.clone().text());

// Create and accept a real invitation to verify invitation metadata and member export.
const collaboratorEmail = "collaborator-" + randomUUID() + "@example.com";
const collaboratorRegistration = await request("/api/auth/register", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: collaboratorEmail, password })
});
assert.equal(collaboratorRegistration.status, 201, "Collaborator test account should register");
const collaboratorAuth = authCookies(collaboratorRegistration);

const invitation = await request("/api/projects/" + meBody.projects[0].id + "/invitations", {
  method: "POST",
  headers: { Cookie: loginAuth.cookie, "X-CSRF-Token": loginAuth.csrf, "Content-Type": "application/json" },
  body: JSON.stringify({})
});
assert.equal(invitation.status, 201, "Project invitation should be created: " + await invitation.clone().text());
const invitationBody = await invitation.json();
const invitationToken = new URL(invitationBody.invite_url).searchParams.get("invite");
assert.ok(invitationToken, "Invitation URL should contain a one-time token");

const acceptedInvitation = await request("/api/invitations/accept", {
  method: "POST",
  headers: { Cookie: collaboratorAuth.cookie, "X-CSRF-Token": collaboratorAuth.csrf, "Content-Type": "application/json" },
  body: JSON.stringify({ token: invitationToken })
});
assert.equal(acceptedInvitation.status, 200, "Collaborator should accept invitation: " + await acceptedInvitation.clone().text());

const unauthenticatedInbox = await request("/api/account/inbox");
assert.equal(unauthenticatedInbox.status, 401, "The unified inbox must require authentication");
const ownerInboxResponse = await request("/api/account/inbox?limit=500", {
  headers: { Cookie: loginAuth.cookie }
});
assert.equal(ownerInboxResponse.status, 200, "Authenticated owner should load the unified inbox");
const ownerInbox = await ownerInboxResponse.json();
assert.equal(ownerInbox.items.length, 20, "Unified inbox should combine messages from all owned programs without duplication");
assert.ok(ownerInbox.items.some(item => item.project_id === meBody.projects[0].id && item.project_name === meBody.projects[0].name));
assert.ok(ownerInbox.items.some(item => item.project_id === secondProject.id && item.project_name === secondProject.name));

const collaboratorInboxResponse = await request("/api/account/inbox?limit=500", {
  headers: { Cookie: collaboratorAuth.cookie }
});
assert.equal(collaboratorInboxResponse.status, 200, "A project member should load their permitted inbox");
const collaboratorInbox = await collaboratorInboxResponse.json();
assert.equal(collaboratorInbox.items.length, 19, "A collaborator must not see feedback from projects they have not joined");
assert.ok(collaboratorInbox.items.every(item => item.project_id === meBody.projects[0].id));

const accountExport = await request("/api/auth/export", {
  headers: { Cookie: loginAuth.cookie }
});
assert.equal(accountExport.status, 200, "Authenticated account export should succeed");
assert.match(accountExport.headers.get("content-disposition") || "", /attachment.*vibefeedback-account-export\.json/i);
assert.equal(accountExport.headers.get("cache-control"), "no-store");
const exportBody = await accountExport.json();
assert.equal(exportBody.format, "vibefeedback-account-export");
assert.equal(exportBody.version, 2, "Account export should use the complete export schema");
assert.equal(exportBody.account.email, email);
assert.equal(exportBody.projects.length, 2);
assert.equal(exportBody.feedback.length, 20, "Export should include this account's project feedback");
assert.ok(exportBody.feedback.every(item => exportBody.projects.some(project => project.id === item.project_id)), "Export feedback must belong to one of the exported projects");
assert.ok(Array.isArray(exportBody.replies), "Export should include conversation replies");
assert.equal(exportBody.replies.length, 2, "Export should include both team and customer replies");
assert.ok(exportBody.replies.some(reply => reply.author_type === "team" && reply.message === "Smoke-test team reply included in export"));
assert.ok(exportBody.replies.some(reply => reply.author_type === "customer" && reply.message === "Smoke-test customer reply included in export"));
assert.ok(Array.isArray(exportBody.project_members), "Export should include project member records");
assert.equal(exportBody.project_members.length, 3, "Export should include both project owners and the accepted collaborator membership");
assert.ok(exportBody.project_members.some(member => member.email === collaboratorEmail && member.role === "member"));
assert.ok(Array.isArray(exportBody.project_invitations), "Export should include invitation metadata");
assert.equal(exportBody.project_invitations.length, 1, "Export should include the created project invitation");
assert.ok(exportBody.project_invitations[0].accepted_at, "Exported invitation should include its accepted timestamp");
assert.ok(!Object.hasOwn(exportBody.project_invitations[0], "token_hash"), "Invitation export must not include token hashes");
assert.ok(Array.isArray(exportBody.memberships), "Export should include user memberships");
assert.equal(exportBody.memberships.length, 2, "Export should include the owner membership for both owned projects");
assert.ok(!JSON.stringify(exportBody).includes("customer_token"));
assert.ok(!JSON.stringify(exportBody).includes("session_token"));
assert.ok(!JSON.stringify(exportBody).includes("password_hash"));
assert.ok(!JSON.stringify(exportBody).includes("password_salt"));
assert.ok(!JSON.stringify(exportBody).includes("token_hash"));
assert.ok(!JSON.stringify(exportBody).includes("csrf"));

const invalidDelete = await request("/api/auth/account", {
  method: "DELETE",
  headers: { Cookie: loginAuth.cookie, "Content-Type": "application/json" },
  body: JSON.stringify({ confirmation_email: email })
});
assert.equal(invalidDelete.status, 403, "Account deletion must require a valid CSRF token");

const deletion = await request("/api/auth/account", {
  method: "DELETE",
  headers: {
    Cookie: loginAuth.cookie,
    "X-CSRF-Token": loginAuth.csrf,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ confirmation_email: email })
});
assert.equal(deletion.status, 200, `Account deletion should succeed: ${await deletion.clone().text()}`);
assert.equal((await deletion.json()).account_deleted, true);

const deletedSession = await request("/api/auth/me", {
  headers: { Cookie: loginAuth.cookie }
});
assert.equal((await deletedSession.json()).authenticated, false, "Deleted account session must no longer authenticate");

const deletedLogin = await request("/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password })
});
assert.equal(deletedLogin.status, 401, "Deleted account credentials must no longer work");

const deletedProjectFeedback = await request("/api/feedback", {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.11" },
  body: JSON.stringify({
    project_public_id: meBody.projects[0].public_id,
    type: "idea", rating: 4, text: "Submission to a deleted project must be rejected"
  })
});
assert.equal(deletedProjectFeedback.status, 404, "Deleted project public ID must no longer accept feedback");

console.log("Smoke test passed: auth lifecycle, feedback submission, rate limit, CSRF-protected account deletion, and data removal.");
