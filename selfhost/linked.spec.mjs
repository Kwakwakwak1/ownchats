import { test, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkedAccounts } from "./linked.mjs";
import { openDatabase } from "./sqlite.mjs";
import { saveSettings, loadSettings } from "../src/settings";
import { hmacSha256Hex } from "../src/crypto";

test("Social sync, account-scoped navigation, signed webhook isolation and OAuth routing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ownchats-roster-"));
  const DB = openDatabase(":memory:");
  DB.migrate();
  const origin = "https://ownchats.example", password = "test-admin-secret", secret = "test-meta-secret";
  const env = { DB, PUBLIC_URL: origin, ADMIN_PASSWORD: password };
  const first = "17841400000000001", second = "17841400000000002";
  await saveSettings(DB, password, {
    meta_app_secret: secret, meta_app_id: "100001", meta_config_id: "200001", ig_user_id: first,
    ig_username: "one", access_token: "first-token", base_url: origin, verify_token: "example",
  });
  let server = await linkedAccounts(env, dir);
  const jobs = [];
  const request = (path, init) => server.fetch(new Request(origin + path, init), { waitUntil: job => jobs.push(job) });
  const roster = { at: Math.floor(Date.now()/1000), accounts: [
    { platform: "instagram", handle: "one", status: "active", id: first },
    { platform: "instagram", handle: "two", status: "active", id: second },
    { platform: "facebook", handle: "Page", status: "active", id: "100001" },
    { platform: "tiktok", handle: "video", status: "active", id: "tt-one" },
  ] };
  const sync = async () => {
    const body = JSON.stringify(roster);
    const sig = await hmacSha256Hex(secret, "ownchats-social-v1:" + body);
    return request("/social/sync", { method: "POST", body, headers: { "x-social-signature": sig } });
  };
  try {
    expect((await request("/social/sync", { method: "POST", body: "{}" })).status).toBe(403);
    expect((await sync()).status).toBe(200);
    expect((await sync()).status).toBe(409);
    expect(server.active()).toHaveLength(2);
    const path = "/ig/" + second;
    expect((await request("/social")).status).toBe(303);
    const login = await request("/login", { method: "POST", body: new URLSearchParams({ password }) });
    const headers = { cookie: login.headers.get("set-cookie").split(";")[0], origin };
    const get = path => request(path, { headers });
    const directory = await (await get("/social")).text();
    expect(directory).toContain("@two");
    expect(directory).toContain("Managed in Social");
    expect(directory).not.toContain("first-token");
    expect((await get("/ig/99999/dashboard")).status).toBe(404);
    const setup = await (await get(path+"/setup")).text();
    expect(setup).toContain('href="' + path + '/setup/connect"');
    expect(setup).toContain(origin+"/webhook");
    const connect = await get(path+"/setup/connect");
    const url = new URL(connect.headers.get("location"));
    expect(url.searchParams.get("redirect_uri")).toBe(origin+"/setup/callback");
    const state = url.searchParams.get("state");
    expect((await get("/setup/callback?state=invalid")).status).toBe(403);
    const graph = vi.spyOn(globalThis,"fetch").mockImplementation(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/oauth/access_token")) return Response.json({ access_token: "second-token" });
      if (path.endsWith("/"+second)) return Response.json({ id: second, username: "two" });
      if (path.endsWith("/subscribed_apps")) return Response.json({ data: [{subscribed_fields:["comments","messages","messaging_postbacks"]}] });
      throw new Error("Unexpected Graph call");
    });
    const callback = await get("/setup/callback?code=example&state="+encodeURIComponent(state));
    expect(callback.headers.get("location")).toBe(path+"/setup#step-5");
    graph.mockRestore();
    expect((await loadSettings(DB,password)).access_token).toBe("first-token");
    server.close();
    server = await linkedAccounts(env,dir);
    const child = server.active()[1].DB;
    expect((await loadSettings(child,password)).access_token).toBe("second-token");
    const report = async (route, account) => {
      const body = JSON.stringify({op:"report",account,at:Math.floor(Date.now()/1000)});
      const sig = await hmacSha256Hex(secret,"ownchats-engagement-v1:"+body);
      return request("/social/engagement/"+route,{method:"POST",body,headers:{"x-social-signature":sig}});
    };
    expect((await report(first,second)).status).toBe(403);
    expect((await report(second,first)).status).toBe(403);
    expect((await report("99999","99999")).status).toBe(404);
    expect((await report(first,first)).status).toBe(200);
    expect((await (await report(second,second)).json()).campaigns).toEqual([]);
    const res = await request(path+"/dashboard/settings/shortcuts",{ method:"POST", headers, body:new URLSearchParams({ shortcut_keywords:"extra" }) });
    expect(res.headers.get("location")).toContain(path+"/dashboard/settings");
    expect((await loadSettings(DB,password)).shortcut_keywords).toBeUndefined();
    const body = JSON.stringify({ object:"instagram", entry: [first,second,"99999"].map(id=>({
      id, time: Math.floor(Date.now()/1000), changes:[{ field:"comments", value:{ id:"comment-"+id, media:{ id:"post" }, text:"test", from:{id:"person"} } }],
    })) });
    const post = sig => request("/webhook", { method:"POST", body, headers:{"x-hub-signature-256":"sha256="+sig} });
    expect((await post("invalid")).status).toBe(403);
    const sig = await hmacSha256Hex(secret,body);
    expect((await post(sig)).status).toBe(200);
    await Promise.all(jobs);
    for (const [db,id] of [[DB,first],[child,second]]) {
      expect((await db.prepare("SELECT id FROM comments").all()).results).toEqual([{id:"comment-"+id}]);
    }
    roster.accounts[1].status="revoked";
    roster.at++;
    expect((await sync()).status).toBe(200);
    expect(server.active()).toHaveLength(1);
    expect((await report(second,second)).status).toBe(404);
    expect((await get(path+"/dashboard")).headers.get("location")).toBe("/social");
    expect((await child.prepare("SELECT count(*) n FROM comments").first("n"))).toBe(1);
  } finally {
    vi.restoreAllMocks();
    server.close();
    DB.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
