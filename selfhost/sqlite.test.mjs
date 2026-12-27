import test from "node:test";
import assert from "node:assert/strict";
import { migrations, openDatabase } from "./sqlite.mjs";

test("migrations are atomic and tracked by full filename, even for the two 0013s", async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const files = migrations();
  db.migrate(files);
  db.migrate(files);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM ownchats_migrations").first("n"), files.length);
  assert.throws(() => db.migrate([{ name: "bad.sql", sql: "CREATE TABLE partial (id INTEGER); INVALID;" }]));
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name = 'partial'").first(), null);
});

test("a failed batch rolls back all its writes", async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  db.migrate();
  const insert = db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, 1)");
  await assert.rejects(db.batch([insert.bind("key", "one"), insert.bind("key", "two")]));
  assert.equal(await db.prepare("SELECT * FROM settings WHERE key = ?").bind("key").first(), null);
});
