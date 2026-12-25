import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureInstance } from "./instance-config.mjs";

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const setup = (t) => {
  const root = mkdtempSync(join(tmpdir(), "ownchats-config-"));
  copyFileSync(new URL("../wrangler.jsonc", import.meta.url), join(root, "wrangler.jsonc"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const config = (path) => JSON.parse(readFileSync(path, "utf8"));

test("three accounts use distinct workers, databases and one cron each", (t) => {
  const root = setup(t);
  const accounts = ["kwakworks", "kwakwakwak", "beardbandbykwak"];
  const names = ["ownchats-kwakworks", "ownchats-kwakwakwak", "ownchats-beardband"];
  accounts.forEach((account, index) => {
    const path = configureInstance(root, account, ids[index]);
    const result = config(path);
    assert.equal(result.name, names[index]);
    assert.equal(result.main, "src/index.ts");
    assert.deepEqual(result.triggers, { crons: ["* * * * *"] });
    assert.deepEqual(result.d1_databases, [{ binding: "DB", database_name: names[index], database_id: ids[index], migrations_dir: "migrations" }]);
    assert.deepEqual(result.vars, { ACCESS_TEAM: "", ACCESS_AUD: "", PUBLIC_URL: "" });
    assert.equal(configureInstance(root, account, ids[index]), path);
  });
});

test("refuses unknown accounts, invalid UUIDs, shared databases and silent rebinding", (t) => {
  const root = setup(t);
  assert.throws(() => configureInstance(root, "constructor", ids[0]), /Unknown account/);
  assert.throws(() => configureInstance(root, "kwakworks", "bad"), /UUID/);
  const path = configureInstance(root, "kwakworks", ids[0]);
  assert.throws(() => configureInstance(root, "kwakwakwak", ids[0]), /already assigned/);
  assert.equal(existsSync(join(root, "wrangler.kwakwakwak.json")), false);
  assert.throws(() => configureInstance(root, "kwakworks", ids[1]), /already differs/);
  assert.equal(config(path).d1_databases[0].database_id, ids[0]);
});
