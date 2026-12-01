import test from "node:test";
import assert from "node:assert/strict";
import { postgresPlaceholders } from "../postgres/adapter.js";

test("converts positional D1 placeholders to PostgreSQL placeholders", () => {
  assert.equal(
    postgresPlaceholders("SELECT * FROM users WHERE email = ? AND disabled_at IS NULL LIMIT ?"),
    "SELECT * FROM users WHERE email = $1 AND disabled_at IS NULL LIMIT $2"
  );
});

test("leaves SQL without parameters unchanged", () => {
  assert.equal(postgresPlaceholders("SELECT now()"), "SELECT now()");
});

test("converts every parameter in an update statement in order", () => {
  assert.equal(
    postgresPlaceholders("UPDATE feedback SET status = ?, priority = ?, tags_json = ? WHERE id = ? AND project_id = ?"),
    "UPDATE feedback SET status = $1, priority = $2, tags_json = $3 WHERE id = $4 AND project_id = $5"
  );
});

test("does not replace question marks inside SQL string or quoted identifiers", () => {
  assert.equal(
    postgresPlaceholders("SELECT '?' AS marker, \"?\" AS identifier WHERE id = ?"),
    "SELECT '?' AS marker, \"?\" AS identifier WHERE id = $1"
  );
});

test("does not replace question marks inside line and block comments", () => {
  assert.equal(
    postgresPlaceholders("SELECT ? -- ignore ?\\n/* ignore ? */ WHERE id = ?"),
    "SELECT $1 -- ignore ?\\n/* ignore ? */ WHERE id = $2"
  );
});

test("does not replace question marks inside PostgreSQL dollar-quoted strings", () => {
  assert.equal(
    postgresPlaceholders("SELECT $$?$$, $body$?$body$ WHERE id = ?"),
    "SELECT $$?$$, $body$?$body$ WHERE id = $1"
  );
});
