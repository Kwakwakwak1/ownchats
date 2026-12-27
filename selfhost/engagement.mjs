import { campaignFromForm, insertCampaignStatement, listCampaigns, matchComment } from "../src/campaigns";
import { hmacSha256Hex, safeEqual } from "../src/crypto";
import { WEBHOOK_FIELDS } from "../src/meta/graph";
import { shortcutKeywords } from "../src/settings";
import { campaignCounts } from "../src/stats";

// Only the primary pilot profile. Never resolve a target by display name.
const KW = "17841415168274778";
const error = (status, reason) => Response.json({ error: reason }, { status });
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function initEngagement(db) {
  return db.prepare(`CREATE TABLE IF NOT EXISTS social_bindings (
    target TEXT PRIMARY KEY, media TEXT UNIQUE NOT NULL, campaign INTEGER UNIQUE NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0
  )`).run();
}

function ready(ctx) {
  const s = ctx.settings;
  return !!ctx.meta && !s.token_problem && !!s.webhook_verified_at &&
    WEBHOOK_FIELDS.every(f => s.subscribed_fields?.split(",").includes(f)) &&
    !shortcutKeywords(s).length && s.like_comments !== "on";
}

export async function socialEngagement(request, ctx) {
  if (request.method !== "POST") return error(405,"POST required");
  const { db, settings: s } = ctx;
  const raw = await request.text();
  if (raw.length > 8192 || !s.meta_app_secret ||
      !safeEqual(await hmacSha256Hex(s.meta_app_secret, "ownchats-engagement-v1:" + raw),
        request.headers.get("x-social-signature") ?? "")) return error(403,"Invalid signature");
  let data;
  try { data = JSON.parse(raw); } catch { return error(400,"Invalid JSON"); }
  const now = ctx.now();
  if (!Number.isSafeInteger(data?.at) || Math.abs(now/1000-data.at)>90 ||
      data.account !== KW || s.ig_user_id !== KW || ctx.env.SOCIAL_ACCOUNT_ID !== KW)
    return error(403,"Wrong profile or expired request");
  const { op, target, media } = data;
  if (op === "check") return Response.json({ready: ready(ctx)});
  const campaigns = await listCampaigns(db);
  if (op === "report") {
    const counts = await campaignCounts(ctx);
    const bindings = new Map((await db.prepare("SELECT * FROM social_bindings").all()).results.map(b=>[b.campaign,b]));
    return Response.json({ ready: ready(ctx), campaigns: campaigns.map(c=>{
      const b = bindings.get(c.id), n = counts.get(c.id);
      return { id:c.id, name:c.name, keyword:c.keywords.join(", "), active:c.active,
        media:c.mediaId, target:b?.target ?? null, revision:b?.revision ?? null,
        sent:n?.dmsSent ?? 0, clicks:n?.clicks ?? 0, failed:n?.failedDms ?? 0 };
    }) });
  }
  if (typeof target!=="string" || !uuid.test(target)) return error(422,"Invalid target");
  const binding = await db.prepare("SELECT * FROM social_bindings WHERE target=?").bind(target).first();
  if (op === "pause" || op === "resume") {
    if (!binding || data.revision !== binding.revision) return error(409,"Refresh the campaign");
    if (op === "resume" && !ready(ctx)) return error(409,"Check connection or shared settings");
    const [,changed] = await db.batch([
      db.prepare(`UPDATE campaigns SET active=?, active_changed_at=?, updated_at=?
        WHERE id=? AND media_id=? AND EXISTS (SELECT 1 FROM social_bindings WHERE target=? AND revision=?)`)
        .bind(op==="resume"?1:0,now,now,binding.campaign,binding.media,target,data.revision),
      db.prepare("UPDATE social_bindings SET revision=revision+1 WHERE target=? AND revision=? AND changes()=1")
        .bind(target,data.revision),
    ]);
    return changed.meta.changes ? Response.json({ok:true}) : error(409,"Refresh the campaign");
  }
  if (op !== "activate" || typeof media!=="string" || !/^\d{5,25}$/.test(media))
    return error(422,"Invalid operation or media");
  // Retries, including a lost response after a later pause, never re-enable a campaign.
  if (binding) return binding.media===media && campaigns.some(c=>c.id===binding.campaign && c.mediaId===media)
    ? Response.json({id:binding.campaign}) : error(409,"Binding changed");
  if (!ready(ctx)) return error(503,"Check connection or shared settings");
  if (campaigns.some(c=>c.mediaId===media)) return error(409,"Media already assigned");
  const {name,keyword,message,url,since} = data;
  if (![name,keyword,message,url].every(x=>typeof x==="string" && x.trim()) ||
      !/^[A-Z][A-Z0-9]{2,23}$/.test(keyword) || !/^https:\/\//i.test(url) ||
      !Number.isSafeInteger(since) || since>now+5000 || since<now-86400000) return error(422,"Invalid campaign");
  const form = new FormData();
  for (const [k,v] of Object.entries({name,keywords:keyword,media_id:media,link_url_0:url,
    link_label_0:"View details",link_text:message,email_mode:"none",active:"on"})) form.set(k,v);
  const {input,errors} = campaignFromForm(form,now);
  if (errors.length) return error(422,"Check campaign fields");
  // Capture comments delivered before Social's publish confirmation. The pipeline
  // still owns deduplication, account checks, reply windows and delivery limits.
  const early = (await db.prepare(`SELECT id,text FROM comments WHERE media_id=? AND commented_at>=?
    AND status='skipped' AND reason='no matching campaign' AND from_id IS NOT NULL`).bind(media,since).all()).results;
  const ids = early.filter(c=>matchComment([{...input,id:0}],media,c.text,[])).map(c=>c.id);
  try {
    const [created] = await db.batch([
      insertCampaignStatement(db,input,since),
      db.prepare("INSERT INTO social_bindings(target,media,campaign) VALUES(?,?,last_insert_rowid())").bind(target,media),
      db.prepare(`UPDATE comments SET status='new', reason=NULL, campaign_id=(SELECT campaign FROM social_bindings WHERE target=?)
        WHERE media_id=? AND id IN (SELECT value FROM json_each(?)) AND status='skipped' AND reason='no matching campaign'`)
        .bind(target,media,JSON.stringify(ids)),
    ]);
    return Response.json({id:created.results[0].id});
  } catch (e) {
    if (String(e).includes("UNIQUE constraint")) return error(409,"Conflicting binding");
    throw e;
  }
}
