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

test("imports in one transaction, verifies row counts, and omits sessions and rate limits", async () => {
  const calls = [];
  const rows = { users: 0, projects: 0, feedback: 0, sessions: 0, auth_rate_limits: 0 };
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      const count = sql.match(/^SELECT COUNT\(\*\)::bigint AS count FROM ([a-z_]+)$/);
      if (count) return { rows: [{ count: String(rows[count[1]]) }] };
      const insert = sql.match(/^INSERT INTO ([a-z_]+) /);
      if (insert) rows[insert[1]] += 1;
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
  const inserts = calls.filter(call => call.sql.startsWith("INSERT INTO "));
  assert.equal(inserts.length, 3);
  for (const call of inserts) {
    const placeholderCount = (call.sql.match(/\$\d+/g) || []).length;
    assert.equal(placeholderCount, call.values.length);
    assert.ok(call.sql.includes("VALUES ($1"));
    assert.ok(!call.sql.includes("VALUES (1,"));
  }
  assert.equal(calls.filter(call => call.sql.startsWith("SELECT COUNT")).length, 8);
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  assert.ok(!calls.some(call => call.sql.startsWith("INSERT INTO sessions")));
  assert.ok(!calls.some(call => call.sql.startsWith("INSERT INTO auth_rate_limits")));
});

test("rolls back when post-import row-count verification fails", async () => {
  const calls = [];
  const rows = { users: 0, projects: 0, feedback: 0, sessions: 0, auth_rate_limits: 0 };
  let feedbackVerification = false;
  const client = {
    async query(sql) {
      calls.push(sql);
      const count = sql.match(/^SELECT COUNT\(\*\)::bigint AS count FROM ([a-z_]+)$/);
      if (count) {
        const table = count[1];
        if (table === "feedback" && rows.feedback > 0) feedbackVerification = true;
        const actual = table === "feedback" && feedbackVerification ? rows.feedback - 1 : rows[table];
        return { rows: [{ count: String(actual) }] };
      }
      const insert = sql.match(/^INSERT INTO ([a-z_]+) /);
      if (insert) rows[insert[1]] += 1;
      return { rows: [] };
    },
    release() {}
  };
  const pool = { async connect() { return client; } };
  await assert.rejects(importMigrationBundle(pool, validBundle()), /Import verification failed for "feedback"/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.includes("COMMIT"));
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
