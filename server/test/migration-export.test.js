import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMigrationBundleFromSql } from "../migration/export-d1-sql.js";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../migration/export-d1-sql.js", import.meta.url));

const fixture = `
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, password_algorithm TEXT NOT NULL, password_iterations INTEGER NOT NULL, password_hash_version INTEGER NOT NULL, email_verified_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, disabled_at TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, name TEXT NOT NULL, public_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT);
CREATE TABLE feedback (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, rating INTEGER, text TEXT NOT NULL, email TEXT, page TEXT, tags_json TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
INSERT INTO users VALUES ('u1','user@example.com','hash','salt','PBKDF2-SHA-256',100000,1,NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',NULL);
INSERT INTO projects VALUES ('p1','u1','Main','public1','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',NULL);
INSERT INTO feedback VALUES ('f1','default','idea',NULL,'Legacy feedback',NULL,NULL,'[]','p2','new','2026-01-01T00:00:00.000Z');
COMMIT;
`;

test("converts D1 SQL export to a validated migration bundle", async () => {
  const bundle = await buildMigrationBundleFromSql(fixture, { exportedAt: "2026-12-01T12:00:00.000Z" });
  assert.equal(bundle.format, "vibefeedback-d1-export");
  assert.equal(bundle.source, "cloudflare-d1");
  assert.equal(bundle.exported_at, "2026-12-01T12:00:00.000Z");
  assert.equal(bundle.tables.users[0].email, "user@example.com");
  assert.equal(bundle.tables.projects[0].owner_user_id, "u1");
  assert.equal(bundle.tables.feedback[0].project_id, "default");
});

test("rejects a SQL export missing a required table", async () => {
  const sql = fixture.replace(/CREATE TABLE feedback \([\s\S]*?\);[\s\S]*?INSERT INTO feedback[\s\S]*?\);/, "");
  await assert.rejects(buildMigrationBundleFromSql(sql), /missing required table "feedback"/);
});

test("rejects empty and malformed SQL exports", async () => {
  await assert.rejects(buildMigrationBundleFromSql(" "), /empty/);
  await assert.rejects(buildMigrationBundleFromSql("CREATE TABLE broken ("), /near|incomplete|syntax/i);
});

test("CLI creates a bundle and never overwrites an existing output", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vibefeedback-export-"));
  const input = path.join(dir, "d1-export.sql");
  const output = path.join(dir, "d1-export.json");
  try {
    await writeFile(input, fixture, "utf8");
    const result = await execFileAsync(process.execPath, [cliPath, "--input", input, "--output", output]);
    assert.match(result.stdout, /Validated D1 export bundle created/);
    const firstOutput = await readFile(output, "utf8");
    const bundle = JSON.parse(firstOutput);
    assert.equal(bundle.tables.users.length, 1);
    assert.equal(bundle.tables.projects.length, 1);
    assert.equal(bundle.tables.feedback.length, 1);
    await assert.rejects(
      execFileAsync(process.execPath, [cliPath, "--input", input, "--output", output]),
      error => error.code === 1 && error.stderr.includes("EEXIST: file already exists")
    );
    assert.equal(await readFile(output, "utf8"), firstOutput);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
