import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

// Also runs from stdin inside the network-isolated image, against its /data.
const image = existsSync("/app/server.mjs");
const origin = "https://ownchats.example";
test("login, public origin, webhook verification and persistence across a restart", { timeout: 85_000 }, async t => {
  const dir = mkdtempSync(join(image ? "/data" : tmpdir(), "ownchats-test-"));
  const password = randomUUID();
  let child;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      child.kill("SIGTERM");
      const [code] = await once(child, "exit");
      assert.equal(code, 0);
    }
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, [image ? "server.mjs" : "dist/server.mjs"], {
      env: { HOST: "127.0.0.1", PORT: "0", PUBLIC_URL: origin, DATA_DIR: dir, ADMIN_PASSWORD: password },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [line] = await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => { throw new Error("Exited before listening"); }),
    ]);
    const port = /listening on port (\d+)/.exec(String(line))[1];
    return (path, init) => fetch("http://127.0.0.1:" + port + path, { redirect: "manual", ...init });
  }

  let request = await start();
  assert.equal(await (await request("/health")).text(), "ok");
  assert.equal((await request("/setup")).status, 303);
  assert.equal((await request("/webhook", { method: "POST", body: "{}" })).status, 403);
  const login = from => request("/login", {
    method: "POST", body: new URLSearchParams({ password, next: "/setup" }),
    headers: { origin: from, "x-forwarded-host": "untrusted.example" },
  });
  assert.equal((await login("https://untrusted.example")).status, 403);
  const res = await login(origin);
  assert.equal(res.headers.get("location"), "/setup");
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const setup = await request("/setup", { headers: { cookie } });
  assert.equal(setup.status, 200);
  assert.ok((await setup.text()).includes(origin + "/webhook"));
  await stop();
  request = await start();
  const db = new DatabaseSync(join(dir, "ownchats.sqlite"), { readOnly: true });
  try {
    const setting = key => db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value;
    assert.equal(db.prepare("SELECT count(*) AS n FROM ownchats_migrations WHERE name GLOB '.*'").get().n, 0);
    const challenge = await request("/webhook?hub.mode=subscribe&hub.challenge=ok&hub.verify_token=" + setting("verify_token"));
    assert.equal(await challenge.text(), "ok");
    assert.ok(setting("webhook_verified_at"));
    assert.equal((await request("/dashboard", { headers: { cookie } })).status, 200);
    if (image) {
      for (let i = 0; i < 66 && !setting("alerts_at"); i++) await sleep(1000);
      assert.ok(setting("alerts_at"), "expected a scheduled check after one minute");
    }
  } finally {
    db.close();
  }
});
