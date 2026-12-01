import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPostgresDatabase, createPostgresPool } from "../postgres/adapter.js";
import { importMigrationBundle } from "../migration/bundle.js";

test("PostgreSQL adapter supports D1-style reads, writes, and atomic batches", async () => {
  const pool = createPostgresPool(process.env.DATABASE_URL, { max: 3 });
  const db = createPostgresDatabase(pool);
  const table = "vf_adapter_test_" + randomUUID().replace(/-/g, "");
  try {
    await pool.query("CREATE TABLE " + table + " (id TEXT PRIMARY KEY, value TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0)");

    const inserted = await db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("one", "first").run();
    assert.equal(inserted.meta.changes, 1);

    const row = await db.prepare("SELECT id, value FROM " + table + " WHERE id = ? LIMIT 1").bind("one").first();
    assert.deepEqual(row, { id: "one", value: "first" });

    const all = await db.prepare("SELECT id, value FROM " + table + " ORDER BY id").all();
    assert.equal(all.results.length, 1);

    await assert.rejects(
      db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("one", "duplicate").run(),
      /UNIQUE constraint failed:/
    );

    const updated = await db.prepare("UPDATE " + table + " SET hits = hits + 1 WHERE id = ?").bind("one").run();
    assert.equal(updated.meta.changes, 1);

    const batch = await db.batch([
      db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("two", "second"),
      db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("three", "third")
    ]);
    assert.equal(batch.length, 2);

    await assert.rejects(db.batch([
      db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("rolled-back", "must not remain"),
      db.prepare("INSERT INTO " + table + " (id, value) VALUES (?, ?)").bind("one", "duplicate")
    ]));
    const rolledBack = await db.prepare("SELECT id FROM " + table + " WHERE id = ?").bind("rolled-back").first();
    assert.equal(rolledBack, null);
  } finally {
    await pool.query("DROP TABLE IF EXISTS " + table);
    await pool.end();
  }
});


test("migration importer inserts parameterized rows into PostgreSQL", async () => {
  const pool = createPostgresPool(process.env.DATABASE_URL, { max: 3 });
  const suffix = randomUUID();
  const userId = "migration-user-" + suffix;
  const projectId = "migration-project-" + suffix;
  const feedbackId = "migration-feedback-" + suffix;
  const email = "migration-" + suffix + "@example.com";
  const now = new Date().toISOString();
  const bundle = {
    format: "vibefeedback-d1-export",
    version: 1,
    exported_at: now,
    source: "cloudflare-d1",
    tables: {
      users: [{
        id: userId, email, password_hash: "test-hash", password_salt: "test-salt",
        password_algorithm: "PBKDF2-SHA-256", password_iterations: 100000,
        password_hash_version: 1, email_verified_at: null, created_at: now,
        updated_at: now, disabled_at: null
      }],
      projects: [{
        id: projectId, owner_user_id: userId, name: "Migration integration test",
        public_id: "migration-" + suffix, created_at: now, updated_at: now, archived_at: null
      }],
      feedback: [{
        id: feedbackId, project_id: "default", type: "idea", rating: null,
        text: "Importer integration test", email: null, page: null, tags_json: "[]",
        priority: "p2", status: "new", created_at: now
      }]
    }
  };

  try {
    const counts = await importMigrationBundle(pool, bundle);
    assert.deepEqual(counts, { users: 1, projects: 1, feedback: 1 });
    const importedUser = await pool.query(
      "SELECT id, email, password_hash, password_salt, password_algorithm, password_iterations, password_hash_version, email_verified_at, created_at, updated_at, disabled_at FROM users WHERE id = $1",
      [userId]
    );
    assert.deepEqual(importedUser.rows, bundle.tables.users);

    const importedProject = await pool.query(
      "SELECT id, owner_user_id, name, public_id, created_at, updated_at, archived_at FROM projects WHERE id = $1",
      [projectId]
    );
    assert.deepEqual(importedProject.rows, bundle.tables.projects);

    const importedFeedback = await pool.query(
      "SELECT id, project_id, type, rating, text, email, page, tags_json, priority, status, created_at FROM feedback WHERE id = $1",
      [feedbackId]
    );
    assert.deepEqual(importedFeedback.rows, bundle.tables.feedback);
    assert.equal(importedFeedback.rows[0].project_id, "default");

    const transientTables = await pool.query(
      "SELECT (SELECT COUNT(*) FROM sessions)::int AS sessions, (SELECT COUNT(*) FROM auth_rate_limits)::int AS auth_rate_limits"
    );
    assert.deepEqual(transientTables.rows[0], { sessions: 0, auth_rate_limits: 0 });
  } finally {
    await pool.query("DELETE FROM feedback WHERE id = $1", [feedbackId]);
    await pool.query("DELETE FROM projects WHERE id = $1", [projectId]);
    await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});
