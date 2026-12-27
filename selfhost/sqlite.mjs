import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function migrations(directory = "migrations") {
  return readdirSync(directory).filter(name => !name.startsWith(".") && name.endsWith(".sql")).sort()
    .map(name => ({ name, sql: readFileSync(join(directory, name), "utf8") }));
}

// Only the D1 methods used by OwnChats. A batch is synchronous inside its
// transaction, so another request cannot interleave queries on the connection.
export function openDatabase(filename) {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  const changed = db.prepare("SELECT changes() AS n");
  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function prepare(sql, values = []) {
    function execute() {
      const stmt = db.prepare(sql);
      // In node:sqlite, ?1, ?2 etc. are named parameters. A statement
      // in OwnChats uses either numbered placeholders or plain '?'.
      const args = /\?\d/.test(sql)
        ? [Object.fromEntries(values.map((value, i) => ["?" + (i + 1), value]))]
        : values;
      const results = stmt.all(...args);
      const changes = /^\s*SELECT\b/i.test(sql) ? 0 : changed.get().n;
      return { success: true, results, meta: { changes } };
    }
    return {
      bind: (...args) => prepare(sql, args),
      execute,
      async first(column) {
        const row = execute().results[0];
        return (column === undefined ? row : row?.[column]) ?? null;
      },
      async run() { return execute(); },
      async all() { return execute(); },
    };
  }

  return {
    prepare,
    async batch(statements) {
      return transaction(() => statements.map(stmt => stmt.execute()));
    },
    migrate(files = migrations()) {
      transaction(() => {
        db.exec("CREATE TABLE IF NOT EXISTS ownchats_migrations (name TEXT PRIMARY KEY)");
        const applied = db.prepare("SELECT 1 FROM ownchats_migrations WHERE name = ?");
        const mark = db.prepare("INSERT INTO ownchats_migrations (name) VALUES (?)");
        // Two upstream migrations start with 0013. Track the entire name.
        for (const { name, sql } of files) {
          if (applied.get(name)) continue;
          db.exec(sql);
          mark.run(name);
        }
      });
    },
    close() { db.close(); },
  };
}
