import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import { validateMigrationBundle } from "./bundle.js";

const require = createRequire(import.meta.url);
const sqlJsEntry = require.resolve("sql.js");
const TABLE_FIELDS = {
  users: ["id", "email", "password_hash", "password_salt", "password_algorithm", "password_iterations", "password_hash_version", "email_verified_at", "created_at", "updated_at", "disabled_at"],
  projects: ["id", "owner_user_id", "name", "public_id", "created_at", "updated_at", "archived_at"],
  feedback: ["id", "project_id", "type", "rating", "text", "email", "page", "tags_json", "priority", "status", "created_at"]
};

function readTable(db, table, fields) {
  const info = db.exec(`PRAGMA table_info("${table}")`);
  if (!info.length) throw new Error(`D1 SQL export is missing required table "${table}"`);
  const available = new Set(info[0].values.map(row => row[1]));
  for (const field of fields) if (!available.has(field)) throw new Error(`D1 table "${table}" is missing required column "${field}"`);
  const statement = db.prepare(`SELECT ${fields.join(", ")} FROM "${table}" ORDER BY rowid`);
  const rows = [];
  try { while (statement.step()) rows.push(statement.getAsObject()); }
  finally { statement.free(); }
  return rows;
}

export async function buildMigrationBundleFromSql(sql, { exportedAt = new Date().toISOString() } = {}) {
  if (typeof sql !== "string" || !sql.trim()) throw new Error("D1 SQL export is empty");
  const SQL = await initSqlJs({ locateFile: file => path.join(path.dirname(sqlJsEntry), file) });
  const db = new SQL.Database();
  try {
    db.exec(sql);
    const tables = Object.fromEntries(Object.entries(TABLE_FIELDS).map(([table, fields]) => [table, readTable(db, table, fields)]));
    const bundle = { format: "vibefeedback-d1-export", version: 1, source: "cloudflare-d1", exported_at: exportedAt, tables };
    validateMigrationBundle(bundle);
    return bundle;
  } finally { db.close(); }
}

function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg !== "--input" && arg !== "--output") throw new Error(`Unknown argument: ${arg}`);
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    values[arg.slice(2)] = value;
    i += 1;
  }
  if (!values.input || !values.output) throw new Error("Usage: node server/migration/export-d1-sql.js --input ./d1-export.sql --output ./d1-export.json");
  if (path.resolve(values.input) === path.resolve(values.output)) throw new Error("Input and output paths must be different");
  return values;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sql = await readFile(args.input, "utf8");
  const bundle = await buildMigrationBundleFromSql(sql);
  await writeFile(args.output, JSON.stringify(bundle, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  const counts = Object.fromEntries(Object.entries(bundle.tables).map(([table, rows]) => [table, rows.length]));
  process.stdout.write(`Validated D1 export bundle created: ${JSON.stringify(counts)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(`D1 export conversion failed: ${error.message}\n`); process.exitCode = 1; });
}
