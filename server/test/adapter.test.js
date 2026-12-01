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
