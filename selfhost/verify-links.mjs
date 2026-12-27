// Run as a bundle inside the service. No messages, writes or secret output.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { decryptText } from "../src/crypto.ts";
import { GraphMetaClient, WEBHOOK_FIELDS } from "../src/meta/graph.ts";

const { DATA_DIR = "/data", ADMIN_PASSWORD: password } = process.env;
for (const name of readdirSync(DATA_DIR).filter(s => /^(ownchats|ig-\d+)\.sqlite$/.test(s))) {
  const db = new DatabaseSync(join(DATA_DIR, name), { readOnly: true });
  const read = key => db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value;
  const id = read("ig_user_id");
  const handle = read("ig_username");
  if (!id || !read("access_token")) {
    console.log(name, "Awaiting authorization");
    db.close();
    continue;
  }
  try {
    const token = await decryptText(password, read("access_token"));
    const secret = await decryptText(password, read("meta_app_secret"));
    if (!token || !secret) throw Error("Grant unavailable");
    const client = new GraphMetaClient("https://graph.facebook.com", token, id, read("meta_app_id"), secret);
    const [profile, subscription, info] = await Promise.all([client.getAccount(), client.getSubscribedFields(), client.tokenInfo()]);
    const checks = {
      identity: profile.id === id && profile.username === handle,
      activeGrant: info.valid,
      scopes: ["instagram_basic","instagram_manage_messages","instagram_manage_comments","instagram_manage_insights"].every(s => info.scopes.includes(s)),
      subscribed: WEBHOOK_FIELDS.every(s => subscription.includes(s)),
      verified: !!read("webhook_verified_at"),
      scheduled: Date.now() - Number(read("alerts_at") ?? 0) < 7*60*1000,
      activeCampaigns: db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE active=1").get().n,
      mediaRead: !!read("posts_listed_at") && !read("posts_problem"),
    };
    console.log(handle, checks);
    if (Object.values(checks).includes(false)) process.exitCode = 1;
  } catch (error) {
    console.error(handle, "Unable to verify", error.name, error.code);
    process.exitCode = 1;
  } finally { db.close(); }
}
