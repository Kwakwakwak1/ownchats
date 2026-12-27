// Run inside the service after Meta has explicitly granted both named accounts.
// No tokens are exported. Check identity and subscription before saving.
import { join } from "node:path";
import { openDatabase } from "./sqlite.mjs";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { graphClientFromSettings, WEBHOOK_FIELDS } from "../src/meta/graph.ts";

const [target, handle, mode] = process.argv.slice(2);
const { DATA_DIR = "/data", ADMIN_PASSWORD: password } = process.env;
if (!/^\d{5,25}$/.test(target) || !handle || !["check", "link"].includes(mode)) throw Error("Expected Instagram ID, handle, check or link");
const primary = openDatabase(join(DATA_DIR,"ownchats.sqlite"));
const grant = await loadSettings(primary,password);
if (!grant.access_token || !grant.meta_app_secret || target === grant.ig_user_id) throw Error("Need a different authorized primary account");
const client = graphClientFromSettings({}, { ...grant, ig_user_id: target });
try {
  const profile = await client.getAccount();
  if (profile.id !== target || profile.username !== handle) throw Error("Account mismatch");
  console.log("Verified profile",profile.username);
  if (mode === "link") {
    const expected = JSON.parse(grant.social_roster).accounts.some(a => a.platform === "instagram" && a.id === target && a.handle === handle && a.status === "active");
    if (!expected) throw Error("Not active in Social");
    const child = openDatabase(join(DATA_DIR,"ig-" + target + ".sqlite"));
    const settings = await loadSettings(child,password);
    if (settings.ig_account_hint !== target || settings.access_token || settings.meta_app_id !== grant.meta_app_id) throw Error("Existing grant or incorrect target");
    await client.subscribeWebhooks(WEBHOOK_FIELDS);
    const fields = await client.getSubscribedFields();
    if (!WEBHOOK_FIELDS.every(field => fields.includes(field))) throw Error("Subscription incomplete");
    await saveSettings(child,password,{ig_user_id:target,ig_username:handle,access_token:grant.access_token,subscribed_fields:fields.join(",")});
    console.log("Linked",handle,fields);
    child.close();
  }
} catch (error) {
  console.error("Grant check failed",error.name,error.code,error.subcode);
  process.exitCode=1;
} finally {primary.close();}
