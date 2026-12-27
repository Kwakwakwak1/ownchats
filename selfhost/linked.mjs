import { socialEngagement, initEngagement } from "./engagement.mjs";
import { join } from "node:path";
import { openDatabase } from "./sqlite.mjs";
import app from "../src/index.ts";
import { isAdmin } from "../src/auth.ts";
import { buildCtx } from "../src/context.ts";
import { hmacSha256Hex, safeEqual, verifySigned } from "../src/crypto.ts";
import { graphClientFromSettings, WEBHOOK_FIELDS } from "../src/meta/graph.ts";
import { html, page, redirect } from "../src/pages/html.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { processPayload, signatureValid } from "../src/webhook.ts";

const numericId = /^\d{5,25}$/;
const context = env => buildCtx(env, { meta: graphClientFromSettings });
const reject = (status = 404) => new Response("Not available", { status });
const rootPath = id => "/ig/" + id;
const current = account => account.platform === "instagram" && account.status === "active";
const social = "https://social.kwakwakwak.com/accounts";

function validRoster(data) {
  if (!Number.isSafeInteger(data?.at) || !Array.isArray(data.accounts) || data.accounts.length > 100) return false;
  const ids = new Set();
  for (const a of data.accounts) {
    if (!a || !["instagram", "facebook", "tiktok"].includes(a.platform) ||
        typeof a.id !== "string" || !a.id || a.id.length > 100 ||
        (a.platform === "instagram" && !numericId.test(a.id)) ||
        typeof a.handle !== "string" || a.handle.length > 150 ||
        !["active", "revoked", "needs_reauth"].includes(a.status)) return false;
    const key = a.platform + ":" + a.id;
    if (ids.has(key)) return false;
    ids.add(key);
  }
  return true;
}

// Keep paths stable across renames and browser tabs. Only local routes are
// scoped. Absolute switcher links and redirects to Meta stay unchanged.
export async function scoped(response, prefix) {
  if (!prefix) return response;
  const location = response.headers.get("location");
  if (location && /^\/(?!\/)/.test(location)) response.headers.set("location", prefix + location);
  if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
  const doc = (await response.text()).replace(/(\s(?:href|action|formaction)=")\/(?!\/)/g, "$1" + prefix + "/");
  return new Response(doc, { status: response.status, headers: response.headers });
}

export async function linkedAccounts(root, dir) {
  const origin = root.PUBLIC_URL;
  const password = root.ADMIN_PASSWORD;
  const db = root.DB;
  await initEngagement(db);
  const secondary = new Map();
  let roster, mainId, clients = new Map();
  const saved = await db.prepare("SELECT value FROM settings WHERE key = 'social_roster'").first("value");
  if (saved) await install(JSON.parse(saved));

  function prefix(id) { return id === mainId ? "" : rootPath(id); }
  function nav(id) {
    const entries = roster.accounts.filter(current).map(a => ({
      name: "@" + a.handle, mark: a.handle.slice(0, 2).toUpperCase() || "IG", current: a.id === id,
      line: "Instagram", href: origin + prefix(a.id) + "/",
    }));
    return [
      ...entries,
      { name: "Linked accounts", mark: "IG", line: "Connections and status", href: origin + "/social", current: id === null },
      { name: "Kwak Social", mark: "S", line: "Manage all accounts", href: social },
    ];
  }

  async function install(data) {
    const master = await loadSettings(db, password);
    if (!validRoster(data) || !numericId.test(master.ig_user_id) || !master.meta_app_secret ||
        !master.meta_config_id || !master.meta_app_id) throw new Error("Missing primary account configuration");
    mainId = master.ig_user_id;
    const next = new Map();
    for (const a of data.accounts.filter(current)) {
      let DB = db;
      if (a.id !== mainId) {
        if (!secondary.has(a.id)) {
          const child = openDatabase(join(dir, "ig-" + a.id + ".sqlite"));
          child.migrate();
          await initEngagement(child);
          secondary.set(a.id, child);
        }
        DB = secondary.get(a.id);
        const old = await loadSettings(DB, password);
        if (old.ig_user_id && old.ig_user_id !== a.id) throw new Error("Account mismatch");
        const fields = {
          meta_app_id: master.meta_app_id, meta_app_secret: master.meta_app_secret, meta_config_id: master.meta_config_id,
          ig_account_hint: a.id, base_url: origin + prefix(a.id), verify_token: master.verify_token,
          webhook_verified_at: master.webhook_verified_at, published_confirmed_at: master.published_confirmed_at,
        };
        await saveSettings(DB, password, Object.fromEntries(Object.entries(fields).filter(([key, value]) => old[key] !== value)));
      }
      next.set(a.id, { ...root, DB, PUBLIC_URL: origin + prefix(a.id), SOCIAL_ORIGIN: origin, SOCIAL_ACCOUNT_ID: a.id });
    }
    await db.prepare("INSERT INTO settings(key,value,updated_at) VALUES ('social_roster',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
      .bind(JSON.stringify(data), Date.now()).run();
    roster = data;
    clients = next;
    for (const [id, env] of clients) env.APP_SWITCHER = nav(id);
  }

  let updating = false;
  async function sync(request) {
    if (request.method !== "POST") return reject(405);
    const s = await loadSettings(db, password);
    const body = await request.text();
    if (!s.meta_app_secret || !safeEqual(await hmacSha256Hex(s.meta_app_secret, "ownchats-social-v1:" + body),
      request.headers.get("x-social-signature") ?? "")) return reject(403);
    let data;
    try { data = JSON.parse(body); } catch { return reject(400); }
    if (!validRoster(data) || Math.abs(Date.now()/1000 - data.at) > 180) return reject(400);
    if (updating || data.at <= (roster?.at ?? 0)) return reject(409);
    updating = true;
    try { await install(data); } finally { updating = false; }
    return new Response("ok");
  }

  async function directory(request) {
    if (!(await isAdmin(await context(root), request))) return redirect("/login?next=/dashboard");
    const rows = await Promise.all(roster.accounts.map(async a => {
      const env = current(a) && clients.get(a.id);
      const s = env && await loadSettings(env.DB, password);
      const connected = s && s.access_token && s.ig_user_id === a.id && !s.token_problem;
      const ready = connected && WEBHOOK_FIELDS.every(f => s.subscribed_fields?.split(",").includes(f));
      const status = !env ? a.status === "active" ? "Managed in Social" : "Inactive in Social"
        : ready ? "Connected" : connected ? "Check webhooks" : "Connect Instagram";
      const url = env ? origin + prefix(a.id) + (ready ? "/dashboard" : "/setup#step-4") : social;
      return html`<li class="u-row"><div class="u-t"><b>${a.platform === "facebook" ? "" : "@"}${a.handle || a.id}</b>
        <span class="u-st">${a.platform} · ${status}</span></div><a class="u-btn" href="${url}">${!env ? "Social" : ready ? "Campaigns" : "Set up"}</a></li>`;
    }));
    return page("Linked accounts", html`<h1>Linked accounts</h1><div class="u-card"><ul class="u-list">${rows}</ul></div>
      <p class="hint">Instagram campaigns and leads stay separate for each account. Facebook and TikTok are managed in <a href="${social}">Kwak Social</a>.</p>
      <p class="hint">Last sync · ${new Date(roster.at*1000).toUTCString()}</p>`, { nav: "setup", apps: nav(null) });
  }

  async function webhook(request, execution) {
    const s = await loadSettings(db, password);
    const body = await request.text();
    if (!s.meta_app_secret || !(await signatureValid(s.meta_app_secret, body, request.headers.get("x-hub-signature-256")))) return reject(403);
    let payload;
    try { payload = JSON.parse(body); } catch { return reject(400); }
    if (payload?.object !== "instagram" || !Array.isArray(payload.entry)) return reject(400);
    const groups = new Map();
    for (const entry of payload.entry) {
      if (!clients.has(entry?.id)) continue;
      if (!groups.has(entry.id)) groups.set(entry.id, []);
      groups.get(entry.id).push(entry);
    }
    for (const [id, entry] of groups) {
      const ctx = await context(clients.get(id));
      if (!ctx.meta || ctx.settings.ig_user_id !== id) continue;
      await saveSettings(ctx.db, password, { last_webhook_at: String(ctx.now()) });
      execution.waitUntil(processPayload(ctx, { object: "instagram", entry }).catch(() => console.error("Account webhook failed")));
    }
    return new Response("OK");
  }

  async function fetch(request, execution) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/social/sync") return sync(request);
    // Keep the original primary endpoint during the rolling Social upgrade.
    // Only an active roster entry may supply the database. The signed request
    // must name that same account and match its stored Instagram identity.
    const engagement = path.match(/^\/social\/engagement(?:\/(\d{5,25}))?$/);
    if (engagement) {
      const env = clients.get(engagement[1] ?? mainId);
      return env ? socialEngagement(request, await context(env)) : reject();
    }
    if (!roster) return app.fetch(request, root, execution);
    if (path === "/social") return directory(request);
    if (path === "/webhook") return request.method === "POST" ? webhook(request, execution) : app.fetch(request, root, execution);
    const match = path.match(/^\/ig\/(\d+)(\/.*)?$/);
    let id = match?.[1] || mainId;
    const local = match ? match[2] || "/" : path;
    if (local === "/setup/callback") {
      if (match) return reject();
      const state = await verifySigned(password, url.searchParams.get("state") || "");
      id = state?.match(/^connect:(\d+):\d+$/)?.[1];
      if (!id) return reject(403);
    }
    if (["/health", "/login", "/logout"].includes(local) && !match) return app.fetch(request, root, execution);
    if (["/setup/account-id", "/setup/app", "/webhook"].includes(local) || local.startsWith("//")) return reject();
    const env = clients.get(id);
    if (match && !roster.accounts.some(a => a.platform === "instagram" && a.id === id)) return reject();    if (!env) return local === "/" || local === "/dashboard" ? redirect("/social") : reject();
    url.pathname = local;
    const routed = new Request(url, request);
    return scoped(await app.fetch(routed, env, execution), prefix(id));
  }

  return {
    fetch,
    active: () => roster ? [...clients.values()] : [root],
    close() { for (const child of secondary.values()) child.close(); },
  };
}
