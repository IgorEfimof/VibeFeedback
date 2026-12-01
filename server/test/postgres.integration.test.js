import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createPostgresDatabase, createPostgresPool } from "../postgres/adapter.js";
import { importMigrationBundle } from "../migration/bundle.js";
import { buildMigrationBundleFromSql } from "../migration/export-d1-sql.js";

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

test("D1 SQL export converts to a bundle and imports exact rows into PostgreSQL", async () => {
  const pool = createPostgresPool(process.env.DATABASE_URL, { max: 3 });
  const suffix = randomUUID();
  const userId = "e2e-user-" + suffix;
  const projectId = "e2e-project-" + suffix;
  const feedbackId = "e2e-feedback-" + suffix;
  const email = "e2e-" + suffix + "@example.com";
  const now = new Date().toISOString();
  const literal = value => value === null ? "NULL" : "'" + String(value).replaceAll("'", "''") + "'";
  const insert = (table, fields, values) =>
    "INSERT INTO " + table + " (" + fields.join(",") + ") VALUES (" + values.map(literal).join(",") + ");";

  try {
    const migrationFiles = [
      new URL("../../worker/migrations/0001_init.sql", import.meta.url),
      new URL("../../worker/migrations/0002_saas_core.sql", import.meta.url),
      new URL("../../worker/migrations/0003_auth_rate_limits.sql", import.meta.url)
    ];
    const schema = (await Promise.all(migrationFiles.map(file => readFile(file, "utf8")))).join("\n");
    const sqlExport = schema + "\n" + [
      insert("users",
        ["id","email","password_hash","password_salt","password_algorithm","password_iterations","password_hash_version","email_verified_at","created_at","updated_at","disabled_at"],
        [userId,email,"test-hash","test-salt","PBKDF2-SHA-256",100000,1,null,now,now,null]),
      insert("projects",
        ["id","owner_user_id","name","public_id","created_at","updated_at","archived_at"],
        [projectId,userId,"End-to-end migration test","e2e-" + suffix,now,now,null]),
      insert("feedback",
        ["id","project_id","type","rating","text","email","page","tags_json","priority","status","created_at"],
        [feedbackId,"default","idea",null,"Exact D1-to-PostgreSQL transfer",null,null,"[]","p2","new",now]),
      insert("sessions",
        ["id","user_id","token_hash","created_at","expires_at"],
        ["transient-" + suffix,userId,"session-hash",now,"2027-01-01T00:00:00.000Z"]),
      insert("auth_rate_limits",
        ["bucket_hash","window_start","hits"],
        ["bucket-" + suffix,1760000000,2])
    ].join("\n");

    const bundle = await buildMigrationBundleFromSql(sqlExport);
    assert.deepEqual(Object.keys(bundle.tables).sort(), ["feedback", "projects", "users"]);
    assert.equal(bundle.tables.users[0].id, userId);
    assert.equal(bundle.tables.projects[0].owner_user_id, userId);
    assert.equal(bundle.tables.feedback[0].project_id, "default");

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
