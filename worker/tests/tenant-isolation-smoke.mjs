import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.VF_TEST_BASE_URL || "http://127.0.0.1:8787";
const origin = "https://vibefeedback.pages.dev";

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
  return { email, password, project: body.project, auth: authCookies(response) };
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
  const feedbackA = await submitFeedback(
    tenantA,
    "Private feedback belonging only to tenant A",
    "198.51.100.21"
  );
  const feedbackB = await submitFeedback(
    tenantB,
    "Private feedback belonging only to tenant B",
    "198.51.100.22"
  );

  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 86, 70]);
  const uploadForm = new FormData();
  uploadForm.append("files", new Blob([pngBytes], { type: "image/png" }), "private.png");
  const upload = await request(
    "/api/feedback/" + encodeURIComponent(feedbackA.id) +
    "/attachments?project_public_id=" + encodeURIComponent(tenantA.project.public_id),
    { method: "POST", body: uploadForm }
  );
  assert.equal(upload.status, 201, "Valid image upload should succeed with local R2");
  const uploadBody = await upload.json();
  assert.equal(uploadBody.attachments.length, 1);
  const attachmentId = uploadBody.attachments[0].id;

  const ownA = await getProjectFeedback(tenantA, tenantA.project.id);
  assert.equal(ownA.status, 200, "Tenant A should read its own project feedback");
  const ownABody = await ownA.json();
  assert.equal(ownABody.items.length, 1);
  assert.equal(ownABody.items[0].id, feedbackA.id);
  assert.equal(ownABody.items[0].text, "Private feedback belonging only to tenant A");
  assert.equal(ownABody.items[0].attachments.length, 1, "The owner feedback should include attachment metadata");
  assert.equal(ownABody.items[0].attachments[0].id, attachmentId);

  const ownB = await getProjectFeedback(tenantB, tenantB.project.id);
  assert.equal(ownB.status, 200, "Tenant B should read its own project feedback");
  const ownBBody = await ownB.json();
  assert.equal(ownBBody.items.length, 1);
  assert.equal(ownBBody.items[0].id, feedbackB.id);
  assert.equal(ownBBody.items[0].text, "Private feedback belonging only to tenant B");

  // Attachment downloads must enforce project ownership before touching object storage.
  const attachmentPath =
    `/api/projects/${encodeURIComponent(tenantA.project.id)}/feedback/${encodeURIComponent(feedbackA.id)}/attachments/${encodeURIComponent(attachmentId)}`;
  const anonymousAttachmentRead = await request(attachmentPath);
  assert.equal(anonymousAttachmentRead.status, 401, "Anonymous users must not read private feedback attachments");

  const crossTenantAttachmentRead = await request(attachmentPath, {
    headers: { Cookie: tenantB.auth.cookie }
  });
  assert.equal(crossTenantAttachmentRead.status, 404, "Another tenant must not read this project's attachments");

  const ownerAttachmentRead = await request(attachmentPath, {
    headers: { Cookie: tenantA.auth.cookie }
  });
  assert.equal(ownerAttachmentRead.status, 200, "The owner should be able to download the stored attachment");
  assert.equal(ownerAttachmentRead.headers.get("cache-control"), "private, no-store");
  assert.equal(ownerAttachmentRead.headers.get("x-content-type-options"), "nosniff");
  assert.equal(ownerAttachmentRead.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await ownerAttachmentRead.arrayBuffer()), pngBytes, "Downloaded bytes must match the uploaded image");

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

  const deletedAttachmentRead = await request(attachmentPath, {
    headers: { Cookie: tenantA.auth.cookie }
  });
  assert.equal(deletedAttachmentRead.status, 404, "Deleting feedback must also remove access to its attachment");

  const afterDelete = await getProjectFeedback(tenantA, tenantA.project.id);
  assert.equal(afterDelete.status, 200);
  assert.equal((await afterDelete.json()).items.length, 0, "Deleted feedback must disappear from the owner's backlog");

  const exportA = await request("/api/auth/export", {
    headers: { Cookie: tenantA.auth.cookie }
  });
  assert.equal(exportA.status, 200);
  const exportABody = await exportA.json();
  assert.equal(exportABody.projects.length, 1);
  assert.equal(exportABody.feedback.length, 0);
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
