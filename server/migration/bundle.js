const TABLE_FIELDS = {
  users: [
    "id", "email", "password_hash", "password_salt", "password_algorithm",
    "password_iterations", "password_hash_version", "email_verified_at",
    "created_at", "updated_at", "disabled_at"
  ],
  projects: [
    "id", "owner_user_id", "name", "public_id", "created_at",
    "updated_at", "archived_at"
  ],
  feedback: [
    "id", "project_id", "type", "rating", "text", "email", "page",
    "tags_json", "priority", "status", "created_at"
  ]
};

const REQUIRED_TABLES = ["users", "projects", "feedback"];
const EMPTY_TARGET_TABLES = ["users", "projects", "feedback", "sessions", "auth_rate_limits"];

function fail(message) {
  throw new Error(`Invalid migration bundle: ${message}`);
}

function isString(value) {
  return typeof value === "string";
}

function nullableString(value) {
  return value === null || isString(value);
}

function requireString(row, field, table, { nullable = false, nonEmpty = true } = {}) {
  const value = row[field];
  if (nullable && value === null) return;
  if (!isString(value) || (nonEmpty && value.length === 0)) {
    fail(`${table}.${field} must be ${nullable ? "a string or null" : "a non-empty string"}`);
  }
}

function requireInteger(row, field, table, { nullable = false, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = row[field];
  if (nullable && value === null) return;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${table}.${field} must be an integer in range`);
  }
}

function unique(rows, field, table) {
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row[field])) fail(`duplicate ${table}.${field}: ${row[field]}`);
    seen.add(row[field]);
  }
}

function validateRows(bundle) {
  const tables = bundle.tables;
  for (const table of REQUIRED_TABLES) {
    if (!Array.isArray(tables[table])) fail(`tables.${table} must be an array`);
    for (const [index, row] of tables[table].entries()) {
      if (!row || typeof row !== "object" || Array.isArray(row)) fail(`tables.${table}[${index}] must be an object`);
      for (const field of TABLE_FIELDS[table]) {
        if (!Object.hasOwn(row, field)) fail(`tables.${table}[${index}] is missing ${field}`);
      }
    }
  }

  for (const row of tables.users) {
    for (const field of ["id", "email", "password_hash", "password_salt", "password_algorithm", "created_at", "updated_at"]) {
      requireString(row, field, "users");
    }
    for (const field of ["email_verified_at", "disabled_at"]) requireString(row, field, "users", { nullable: true });
    requireInteger(row, "password_iterations", "users", { min: 1 });
    requireInteger(row, "password_hash_version", "users", { min: 1 });
    if (row.email !== row.email.toLowerCase() || !/^[!-~]+$/.test(row.email)) fail("users.email must be lowercase ASCII");
  }
  unique(tables.users, "id", "users");
  unique(tables.users, "email", "users");

  const userIds = new Set(tables.users.map(row => row.id));
  for (const row of tables.projects) {
    for (const field of ["id", "owner_user_id", "name", "public_id", "created_at", "updated_at"]) {
      requireString(row, field, "projects");
    }
    requireString(row, "archived_at", "projects", { nullable: true });
    if (!userIds.has(row.owner_user_id)) fail(`projects.owner_user_id references missing user ${row.owner_user_id}`);
  }
  unique(tables.projects, "id", "projects");
  unique(tables.projects, "public_id", "projects");

  for (const row of tables.feedback) {
    for (const field of ["id", "project_id", "type", "text", "tags_json", "priority", "status", "created_at"]) {
      requireString(row, field, "feedback");
    }
    for (const field of ["email", "page"]) requireString(row, field, "feedback", { nullable: true });
    requireInteger(row, "rating", "feedback", { nullable: true, min: 1, max: 5 });
    if (!["idea", "bug", "praise", "question"].includes(row.type)) fail("feedback.type has an unsupported value");
    if (!["p0", "p1", "p2", "p3"].includes(row.priority)) fail("feedback.priority has an unsupported value");
    if (!["new", "progress", "done", "rejected"].includes(row.status)) fail("feedback.status has an unsupported value");
    let tags;
    try { tags = JSON.parse(row.tags_json); } catch { fail("feedback.tags_json must contain valid JSON"); }
    if (!Array.isArray(tags)) fail("feedback.tags_json must encode an array");
  }
  unique(tables.feedback, "id", "feedback");
}

export function validateMigrationBundle(bundle) {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) fail("root must be an object");
  if (bundle.format !== "vibefeedback-d1-export") fail("unsupported format");
  if (bundle.version !== 1) fail("unsupported version");
  if (!isString(bundle.exported_at) || Number.isNaN(Date.parse(bundle.exported_at))) fail("exported_at must be a valid timestamp");
  if (bundle.source !== "cloudflare-d1") fail("source must be cloudflare-d1");
  if (!bundle.tables || typeof bundle.tables !== "object" || Array.isArray(bundle.tables)) fail("tables must be an object");
  validateRows(bundle);
  return Object.fromEntries(REQUIRED_TABLES.map(table => [table, bundle.tables[table].length]));
}

export async function importMigrationBundle(pool, bundle) {
  const counts = validateMigrationBundle(bundle);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`LOCK TABLE ${EMPTY_TARGET_TABLES.join(", ")} IN ACCESS EXCLUSIVE MODE`);

    for (const table of EMPTY_TARGET_TABLES) {
      const result = await client.query(`SELECT COUNT(*)::bigint AS count FROM ${table}`);
      if (Number(result.rows[0].count) !== 0) {
        throw new Error(`Refusing import: target table "${table}" is not empty`);
      }
    }

    for (const table of ["users", "projects", "feedback"]) {
      const fields = TABLE_FIELDS[table];
      const columns = fields.join(", ");
      const placeholders = fields.map((_, index) => `$${index + 1}`).join(", ");
      const insert = `INSERT INTO ${table} (${columns}) VALUES (${placeholders})`;
      for (const row of bundle.tables[table]) {
        await client.query(insert, fields.map(field => row[field]));
      }
    }

    // Verify persisted row counts before committing. Any mismatch rolls back the whole import.
    for (const table of REQUIRED_TABLES) {
      const result = await client.query(`SELECT COUNT(*)::bigint AS count FROM ${table}`);
      const actual = Number(result.rows[0].count);
      if (actual !== counts[table]) {
        throw new Error(`Import verification failed for "${table}": expected ${counts[table]}, found ${actual}`);
      }
    }

    await client.query("COMMIT");
    return counts;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}
