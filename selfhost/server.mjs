import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import app from "../src/index.ts";
import { openDatabase } from "./sqlite.mjs";
import { linkedAccounts } from "./linked.mjs";

const { PUBLIC_URL, ADMIN_PASSWORD, LEAD_WEBHOOK_SECRET, APP_SWITCHER } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.trim().length < 12) throw new Error("Set ADMIN_PASSWORD to at least 12 characters.");
const origin = new URL(PUBLIC_URL);
if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") {
  throw new Error("Set PUBLIC_URL to the external HTTPS origin with no path.");
}
const dir = process.env.DATA_DIR || "/data";
process.umask(0o077);
mkdirSync(dir, { recursive: true });
const DB = openDatabase(join(dir, "ownchats.sqlite"));
DB.migrate();
const env = { DB, ADMIN_PASSWORD, PUBLIC_URL: origin.origin, LEAD_WEBHOOK_SECRET, APP_SWITCHER, SELF_HOSTED: true };
const accounts = await linkedAccounts(env, dir);

const pending = new Set();
function track(promise) {
  pending.add(promise);
  const done = () => pending.delete(promise);
  promise.then(done, done);
}

// A webhook may respond before the work finishes. Keep the connection to
// SQLite open until the work has drained, including during a container stop.
const execution = { waitUntil: track };
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await Promise.all(accounts.active().map(async account => {
      const jobs = [];
      await app.scheduled({}, account, { waitUntil: job => jobs.push(job) });
      await Promise.all(jobs);
    }).map(job => job.catch(() => console.error("Account scheduling failed"))));
  } catch {
    console.error("Scheduled job failed");
  } finally {
    running = false;
  }
}

const MAX_BODY = 2 * 1024 * 1024;
async function handle(req, res) {
  if (!["GET", "HEAD", "POST"].includes(req.method)) return res.writeHead(405).end();
  if (!req.url.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
    return res.writeHead(400).end();
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_BODY) return res.writeHead(413).end();
    chunks.push(chunk);
  }
  // Never derive callback URLs or the same-origin check from proxy headers.
  const headers = new Headers();
  for (const name of ["content-type", "origin", "authorization", "cookie", "user-agent", "x-hub-signature-256", "x-social-signature"]) {
    if (req.headers[name] !== undefined) headers.set(name, req.headers[name]);
  }
  headers.set("cf-connecting-ip", req.socket.remoteAddress || "unknown");
  const request = new Request(origin.origin + req.url, {
    method: req.method, headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
  });
  const response = await accounts.fetch(request, execution);
  const body = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = createServer({ requestTimeout: 30_000 }, (req, res) => {
  track(handle(req, res).catch(() => {
    console.error("HTTP request failed");
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }));
});
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST || "0.0.0.0");
await once(server, "listening");
console.log("OwnChats listening on port", server.address().port);
const timer = setInterval(() => track(tick()), 60_000);
async function stop() {
  clearInterval(timer);
  const timeout = setTimeout(() => process.exit(1), 25_000).unref();
  await new Promise(resolve => server.close(resolve));
  while (pending.size) await Promise.allSettled(pending);
  accounts.close();
  DB.close();
  clearTimeout(timeout);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
