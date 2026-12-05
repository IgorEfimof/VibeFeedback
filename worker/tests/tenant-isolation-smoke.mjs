import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = process.env.VF_TEST_ORIGIN || "https://vibefeedback.pages.dev";

async function request(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      Origin: origin,
      "CF-Connecting-IP": "198.51.100.20",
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
  return { cookie: session + "; " + csrf, csrf: csrf.split("=", 2)[1] };
}

async function createAccount(label) {
  const email = `tenant-${label}-${randomUUID()}@example.com`;
  const password = "VibeFeedback-Tenant-Test-2026!";
  const response = await request("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(response.status, 201, `Registration for ${label} should succeed: ${await response.clone().text()}`);
  const body = await response.json();
  return { email, password, user: body.user, project: body.project, auth: authCookies(response) };
}

async function submitFeedback(account, text, ip) {
  const response = await request("/api/feedback", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip
    },
    body: JSON.stringify({
      project_public_id: account.project.public_id,
      type: "idea",
      rating: 5,
      text
    })
  });
  assert.equal(response.status, 201, `Feedback for ${account.email} should be accepted: ${await response.clone().text()}`);
  return response.json();
}

async function getProjectFeedback(account, projectId) {
  return request(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
    headers: { Cookie: account.auth.cookie }
  });
}

async function deleteAccount(account) {
  const response = await request("/api/auth/account", {
    method: "DELETE",
    headers: {
      Cookie: account.auth.cookie,
      "X-CSRF-Token": account.auth.csrf,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ confirmation_email: account.email })
  });
  assert.equal(response.status, 200, `Test account cleanup should succeed: ${await response.clone().text()}`);
}

const tenantA = await createAccount("a");
const tenantB = await createAccount("b");

try {
  const feedbackAItems = [];
  for (let index = 1; index <= 24; index++) {
    feedbackAItems.push(await submitFeedback(
      tenantA,
      index === 1
        ? "Private feedback belonging only to tenant A"
        : `Private feedback ${index} belonging only to tenant A`,
      `198.51.100.${20 + index}`
    ));
  }
  const feedbackA = feedbackAItems[0];
  const feedbackAIds = new Set(feedbackAItems.map(item => item.id));
  const feedbackB = await submitFeedback(
    tenantB,
    "Private feedback belonging only to tenant B",
    "198.51.100.22"
  );

  const membersA = await request(`/api/projects/${encodeURIComponent(tenantA.project.id)}/members`, {
    headers: { Cookie: tenantA.auth.cookie }
  });
  assert.equal(membersA.status, 200, "Project owner should be listed as an active member");
  const membersABody = await membersA.json();
  assert.equal(membersABody.members.length, 1);
  assert.equal(membersABody.members[0].user_id, tenantA.user.id);
  assert.equal(membersABody.members[0].email, tenantA.email);
  assert.equal(membersABody.members[0].role, "owner");

  const assignOwn = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/feedback`,
    {
      method: "PATCH",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        id: feedbackA.id,
        status: "new",
        priority: "p2",
        tags: [],
        assignee_user_id: tenantA.user.id
      })
    }
  );
  assert.equal(assignOwn.status, 200, `Project owner should be assignable: ${await assignOwn.clone().text()}`);

  const assignForeign = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/feedback`,
    {
      method: "PATCH",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        id: feedbackA.id,
        status: "new",
        priority: "p2",
        tags: [],
        assignee_user_id: tenantB.user.id
      })
    }
  );
  assert.equal(assignForeign.status, 400, "A user outside the project must not be assignable");

  const ownA = await getProjectFeedback(tenantA, tenantA.project.id);
  assert.equal(ownA.status, 200, "Tenant A should read its own project feedback");
  const ownABody = await ownA.json();
  assert.equal(ownABody.items.length, 24, "Project owner should see all 24 feedback items");
  assert.deepEqual(new Set(ownABody.items.map(item => item.id)), feedbackAIds);
  const assignedFeedback = ownABody.items.find(item => item.id === feedbackA.id);
  assert.ok(assignedFeedback, "Assigned feedback should remain in the owner's project backlog");
  assert.equal(assignedFeedback.text, "Private feedback belonging only to tenant A");
  assert.equal(assignedFeedback.assignee_user_id, tenantA.user.id);
  assert.equal(assignedFeedback.assignee_email, tenantA.email);

  const ownB = await getProjectFeedback(tenantB, tenantB.project.id);
  assert.equal(ownB.status, 200, "Tenant B should read its own project feedback");
  const ownBBody = await ownB.json();
  assert.equal(ownBBody.items.length, 1);
  assert.equal(ownBBody.items[0].id, feedbackB.id);
  assert.equal(ownBBody.items[0].text, "Private feedback belonging only to tenant B");

  const crossRead = await getProjectFeedback(tenantA, tenantB.project.id);
  assert.equal(crossRead.status, 404, "Tenant A must not read tenant B's project");

  const crossUpdate = await request(
    `/api/projects/${encodeURIComponent(tenantB.project.id)}/feedback`,
    {
      method: "PATCH",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        id: feedbackB.id,
        status: "done",
        priority: "p0",
        tags: ["unauthorized"]
      })
    }
  );
  assert.equal(crossUpdate.status, 404, "Tenant A must not update tenant B's feedback");

  const crossDelete = await request(
    `/api/projects/${encodeURIComponent(tenantB.project.id)}/feedback`,
    {
      method: "DELETE",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ id: feedbackB.id })
    }
  );
  assert.equal(crossDelete.status, 404, "Tenant A must not delete tenant B's feedback");

  const inviteWithoutCsrf = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/invitations`,
    {
      method: "POST",
      headers: {
        Cookie: tenantA.auth.cookie,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    }
  );
  assert.equal(inviteWithoutCsrf.status, 403, "Creating a project invitation must require CSRF validation");

  const createInvite = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/invitations`,
    {
      method: "POST",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    }
  );
  assert.equal(createInvite.status, 201, `Project owner should create an invitation: ${await createInvite.clone().text()}`);
  const inviteBody = await createInvite.json();
  assert.ok(inviteBody.invite_url.includes("?invite="), "Invitation URL should contain a secret token");
  assert.ok(inviteBody.expires_at, "Invitation should have an expiry timestamp");

  const acceptInvite = await request("/api/invitations/accept", {
    method: "POST",
    headers: {
      Cookie: tenantB.auth.cookie,
      "X-CSRF-Token": tenantB.auth.csrf,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ token: new URL(inviteBody.invite_url).searchParams.get("invite") })
  });
  assert.equal(acceptInvite.status, 200, `Invited account should join the project: ${await acceptInvite.clone().text()}`);
  const acceptedBody = await acceptInvite.json();
  assert.equal(acceptedBody.project.id, tenantA.project.id);

  const memberInviteAttempt = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/invitations`,
    {
      method: "POST",
      headers: {
        Cookie: tenantB.auth.cookie,
        "X-CSRF-Token": tenantB.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    }
  );
  assert.equal(memberInviteAttempt.status, 403, "A regular project member must not invite additional members");

  const sharedProjects = await request("/api/auth/me", {
    headers: { Cookie: tenantB.auth.cookie }
  });
  const sharedProjectsBody = await sharedProjects.json();
  assert.equal(sharedProjects.status, 200);
  assert.equal(sharedProjectsBody.projects.length, 2,
    `Invited account should retain its own project and gain exactly one shared project; received: ${JSON.stringify(sharedProjectsBody.projects)}`);
  assert.ok(sharedProjectsBody.projects.some(project => project.id === tenantB.project.id && project.member_role === "owner"),
    "Invited account should remain owner of its own project");
  assert.ok(sharedProjectsBody.projects.some(project => project.id === tenantA.project.id && project.member_role === "member"),
    "Accepted project should appear as a member project in the invited user's project list");

  const sharedMembers = await request(`/api/projects/${encodeURIComponent(tenantA.project.id)}/members`, {
    headers: { Cookie: tenantB.auth.cookie }
  });
  assert.equal(sharedMembers.status, 200, "Invited member should see the project member list");
  assert.equal((await sharedMembers.json()).members.length, 2);

  const sharedFeedback = await getProjectFeedback(tenantB, tenantA.project.id);
  assert.equal(sharedFeedback.status, 200, "Invited member should access the shared project backlog");
  const sharedFeedbackBody = await sharedFeedback.json();
  assert.equal(sharedFeedbackBody.items.length, 24,
    "Invited member should see all 24 project feedback items, not only one assigned or recent item");
  assert.deepEqual(new Set(sharedFeedbackBody.items.map(item => item.id)), feedbackAIds);

  const reusedInvite = await request("/api/invitations/accept", {
    method: "POST",
    headers: {
      Cookie: tenantB.auth.cookie,
      "X-CSRF-Token": tenantB.auth.csrf,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ token: new URL(inviteBody.invite_url).searchParams.get("invite") })
  });
  assert.equal(reusedInvite.status, 410, "Invitation token must be single-use");

  const missingCsrfDelete = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/feedback`,
    {
      method: "DELETE",
      headers: {
        Cookie: tenantA.auth.cookie,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ id: feedbackA.id })
    }
  );
  assert.equal(missingCsrfDelete.status, 403, "Feedback deletion must require CSRF validation");

  const ownDelete = await request(
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/feedback`,
    {
      method: "DELETE",
      headers: {
        Cookie: tenantA.auth.cookie,
        "X-CSRF-Token": tenantA.auth.csrf,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ id: feedbackA.id })
    }
  );
  assert.equal(ownDelete.status, 200, `Tenant A should delete its own feedback: ${await ownDelete.clone().text()}`);
  const ownDeleteBody = await ownDelete.json();
  assert.equal(ownDeleteBody.deleted, true);

  const afterDelete = await getProjectFeedback(tenantA, tenantA.project.id);
  assert.equal(afterDelete.status, 200);
  const afterDeleteBody = await afterDelete.json();
  assert.equal(afterDeleteBody.items.length, 23, "Deleting one feedback item should leave the other 23 intact");

  const exportA = await request("/api/auth/export", {
    headers: { Cookie: tenantA.auth.cookie }
  });
  assert.equal(exportA.status, 200);
  const exportABody = await exportA.json();
  assert.equal(exportABody.projects.length, 1);
  assert.equal(exportABody.feedback.length, 23);
  assert.ok(
    !JSON.stringify(exportABody).includes("Private feedback belonging only to tenant A"),
    "Tenant A's export must not contain deleted feedback"
  );
  assert.ok(
    !JSON.stringify(exportABody).includes("Private feedback belonging only to tenant B"),
    "Tenant A's export must not contain tenant B's feedback"
  );

  const exportB = await request("/api/auth/export", {
    headers: { Cookie: tenantB.auth.cookie }
  });
  assert.equal(exportB.status, 200);
  const exportBBody = await exportB.json();
  assert.equal(exportBBody.projects.length, 1);
  assert.equal(exportBBody.feedback.length, 1);
  assert.equal(exportBBody.feedback[0].id, feedbackB.id);
  assert.ok(
    !JSON.stringify(exportBBody).includes("Private feedback belonging only to tenant A"),
    "Tenant B's export must not contain tenant A's feedback"
  );
} finally {
  await deleteAccount(tenantA);
  await deleteAccount(tenantB);
}

console.log("Tenant isolation test passed: cross-account project reads and feedback updates are denied; account exports contain only each owner's data.");
