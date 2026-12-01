import { Pool } from "pg";

/**
 * Small compatibility layer for the D1 methods used by worker/src/index.js.
 * SQL in the current Worker uses positional '?' parameters; PostgreSQL uses $1…$n.
 * Only prepare/bind/first/all/run/batch are implemented intentionally.
 */
export function postgresPlaceholders(sql) {
  let index = 0;
  let output = "";
  let state = "normal";
  let blockDepth = 0;
  let dollarTag = "";

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];

    if (state === "single" || state === "double") {
      output += char;
      const quote = state === "single" ? "'" : '"';
      if (char === quote && next === quote) {
        output += next;
        i++;
      } else if (char === quote) {
        state = "normal";
      }
      continue;
    }

    if (state === "line-comment") {
      output += char;
      if (char === "\n") state = "normal";
      continue;
    }

    if (state === "block-comment") {
      if (char === "/" && next === "*") {
        output += "/*"; i++; blockDepth++;
      } else if (char === "*" && next === "/") {
        output += "*/"; i++; blockDepth--;
        if (blockDepth === 0) state = "normal";
      } else output += char;
      continue;
    }

    if (state === "dollar-quote") {
      if (sql.startsWith(dollarTag, i)) {
        output += dollarTag;
        i += dollarTag.length - 1;
        state = "normal";
      } else output += char;
      continue;
    }

    if (char === "'") {
      output += char; state = "single";
    } else if (char === '"') {
      output += char; state = "double";
    } else if (char === "-" && next === "-") {
      output += "--"; i++; state = "line-comment";
    } else if (char === "/" && next === "*") {
      output += "/*"; i++; state = "block-comment"; blockDepth = 1;
    } else if (char === "$") {
      const match = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (match) {
        dollarTag = match[0]; output += dollarTag;
        i += dollarTag.length - 1; state = "dollar-quote";
      } else output += char;
    } else if (char === "?") output += "$" + (++index);
    else output += char;
  }
  return output;
}

function normalizeError(error) {
  // The existing Worker recognizes SQLite's "UNIQUE" wording. Preserve the
  // PostgreSQL code while normalizing the message for that existing handler.
  if (error?.code === "23505") {
    // PostgreSQL's native message contains lowercase "unique", while the
    // existing Worker checks SQLite's uppercase "UNIQUE" token.
    error.message = "UNIQUE constraint failed: " + String(error.constraint || "database constraint");
  }
  return error;
}

class BoundStatement {
  constructor(pool, sql, values = []) {
    this.pool = pool;
    this.originalSql = sql;
    this.sql = postgresPlaceholders(sql);
    this.values = values;
  }

  bind(...values) {
    return new BoundStatement(this.pool, this.originalSql, values);
  }

  async first() {
    try {
      const result = await this.pool.query(this.sql, this.values);
      return result.rows[0] ?? null;
    } catch (error) {
      throw normalizeError(error);
    }
  }

  async all() {
    try {
      const result = await this.pool.query(this.sql, this.values);
      return { results: result.rows, success: true, meta: { changes: result.rowCount ?? 0 } };
    } catch (error) {
      throw normalizeError(error);
    }
  }

  async run() {
    try {
      const result = await this.pool.query(this.sql, this.values);
      return { success: true, meta: { changes: result.rowCount ?? 0 } };
    } catch (error) {
      throw normalizeError(error);
    }
  }
}

export function createPostgresDatabase(pool) {
  return {
    prepare(sql) {
      return new BoundStatement(pool, sql);
    },

    async batch(statements) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const results = [];
        for (const statement of statements) {
          const result = await client.query(statement.sql, statement.values);
          results.push({
            success: true,
            meta: { changes: result.rowCount ?? 0 },
            results: result.rows
          });
        }
        await client.query("COMMIT");
        return results;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw normalizeError(error);
      } finally {
        client.release();
      }
    }
  };
}

export function createPostgresPool(connectionString, options = {}) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return new Pool({
    connectionString,
    max: Number(options.max ?? process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    application_name: "vibefeedback-api"
  });
}
