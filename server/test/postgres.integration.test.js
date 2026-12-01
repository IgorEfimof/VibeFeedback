import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPostgresDatabase, createPostgresPool } from "../postgres/adapter.js";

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
