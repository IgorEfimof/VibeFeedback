import test from "node:test";
import assert from "node:assert/strict";
import { importMigrationBundle, validateMigrationBundle } from "../migration/bundle.js";

function validBundle() {
  return {
    format: "vibefeedback-d1-export",
    version: 1,
    exported_at: "2026-12-01T10:00:00.000Z",
    source: "cloudflare-d1",
    tables: {
      users: [{
        id: "u1", email: "user@example.com", password_hash: "hash", password_salt: "salt",
        password_algorithm: "PBKDF2-SHA-256", password_iterations: 100000, password_hash_version: 1,
        email_verified_at: null, created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z", disabled_at: null
      }],
      projects: [{
        id: "p1", owner_user_id: "u1", name: "Main", public_id: "public1",
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", archived_at: null
      }],
      feedback: [{
        id: "f1", project_id: "default", type: "idea", rating: null, text: "Legacy row",
        email: null, page: null, tags_json: "[]", priority: "p2", status: "new",
        created_at: "2026-01-01T00:00:00.000Z"
      }]
    }
  };
}

test("validates and counts a bundle while preserving legacy feedback", () => {
  assert.deepEqual(validateMigrationBundle(validBundle()), { users: 1, projects: 1, feedback: 1 });
  assert.equal(validBundle().tables.feedback[0].project_id, "default");
});

test("rejects a project owned by a missing user", () => {
  const bundle = validBundle();
  bundle.tables.projects[0].owner_user_id = "missing";
  assert.throws(() => validateMigrationBundle(bundle), /missing user/);
});

test("rejects duplicate IDs and invalid tags JSON", () => {
  const duplicate = validBundle();
  duplicate.tables.feedback.push({ ...duplicate.tables.feedback[0] });
  assert.throws(() => validateMigrationBundle(duplicate), /duplicate feedback.id/);

  const invalidTags = validBundle();
  invalidTags.tables.feedback[0].tags_json = "not-json";
  assert.throws(() => validateMigrationBundle(invalidTags), /tags_json/);
});

test("imports in one transaction and omits sessions and rate limits", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT COUNT")) return { rows: [{ count: "0" }] };
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  const pool = { async connect() { return client; } };
  const counts = await importMigrationBundle(pool, validBundle());
  assert.deepEqual(counts, { users: 1, projects: 1, feedback: 1 });
  assert.equal(calls[0].sql, "BEGIN");
  assert.ok(calls.some(call => call.sql.startsWith("INSERT INTO users")));
  assert.ok(calls.some(call => call.sql.startsWith("INSERT INTO projects")));
  assert.ok(calls.some(call => call.sql.startsWith("INSERT INTO feedback")));
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  assert.ok(!calls.some(call => call.sql.startsWith("INSERT INTO sessions")));
  assert.ok(!calls.some(call => call.sql.startsWith("INSERT INTO auth_rate_limits")));
});

test("refuses a non-empty target and rolls back", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("SELECT COUNT")) return { rows: [{ count: "1" }] };
      return { rows: [] };
    },
    release() {}
  };
  const pool = { async connect() { return client; } };
  await assert.rejects(importMigrationBundle(pool, validBundle()), /not empty/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.includes("COMMIT"));
});
