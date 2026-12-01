import { readFile } from "node:fs/promises";
import { createPostgresPool } from "../postgres/adapter.js";
import { importMigrationBundle, validateMigrationBundle } from "./bundle.js";

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const file = argument("--file");
const dryRun = process.argv.includes("--dry-run");
const confirmed = process.argv.includes("--confirm-empty-target");

if (!file || (!dryRun && !confirmed)) {
  console.error("Usage:");
  console.error("  node server/migration/import-bundle.js --file export.json --dry-run");
  console.error("  DATABASE_URL=... node server/migration/import-bundle.js --file export.json --confirm-empty-target");
  console.error("The import command requires --confirm-empty-target and refuses non-empty target tables.");
  process.exit(2);
}

const bundle = JSON.parse(await readFile(file, "utf8"));
const counts = validateMigrationBundle(bundle);
console.log("Bundle validated:", counts);

if (dryRun) {
  console.log("Dry run only. No database connection or writes were made.");
} else {
  const pool = createPostgresPool(process.env.DATABASE_URL);
  try {
    const imported = await importMigrationBundle(pool, bundle);
    console.log("Import committed successfully:", imported);
    console.log("Sessions and rate-limit counters were intentionally not imported.");
  } finally {
    await pool.end();
  }
}
