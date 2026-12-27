import {test,expect} from "vitest";
import {openDatabase} from "./sqlite.mjs";
import {initEngagement,socialEngagement} from "./engagement.mjs";
import {hmacSha256Hex} from "../src/crypto";
import {WEBHOOK_FIELDS} from "../src/meta/graph";
test("signed Kwakworks bindings, early comments, retries and pause",async()=>{
 const db=openDatabase(":memory:"); db.migrate(); await initEngagement(db);
 const account="17841415168274778", secret="test", now=Date.now();
 const ctx={db,settings:{meta_app_secret:secret,ig_user_id:account,subscribed_fields:WEBHOOK_FIELDS.join(","),webhook_verified_at:"1"},meta:{},env:{SOCIAL_ACCOUNT_ID:account},now:()=>now};
 const plan={op:"activate",account,at:Math.floor(now/1000),since:now-1000,target:"abc12345-aaaa-bbbb-cccc-012345678900",media:"18111682616201071",name:"Ornaments",keyword:"ORNAMENT",message:"Your details",url:"https://example.com/"};
 const send=async(fields={},bad=false)=>{
   const body=JSON.stringify({...plan,...fields});
   return socialEngagement(new Request("https://chat.invalid/social/engagement",{method:"POST",body,headers:{"x-social-signature":bad?"bad":await hmacSha256Hex(secret,"ownchats-engagement-v1:"+body)}}),ctx);
 };
 try {
   for(const [id,text] of [["one","ORNAMENT"],["two","other"]]) await db.prepare("INSERT INTO comments (id,media_id,text,from_id,commented_at,received_at,source,status,reason) VALUES (?,?,?,'tester',?,?,'webhook','skipped','no matching campaign')").bind(id,plan.media,text,now,now).run();
   expect((await send({},true)).status).toBe(403);
   expect((await send({at:0})).status).toBe(403);
   expect((await send({account:"12345"})).status).toBe(403);
   expect((await send({media:""})).status).toBe(422);
   expect((await send()).status).toBe(200);
   expect((await send({media:"11111111"})).status).toBe(409);
   expect((await send()).status).toBe(200);
   expect((await db.prepare("SELECT id FROM comments WHERE status='new'").all()).results).toEqual([{id:"one"}]);
   expect((await send({op:"pause",revision:0})).status).toBe(200);
   expect((await send({op:"resume",revision:0})).status).toBe(409);
   await send();
   const report=await (await send({op:"report"})).json();
   expect(report.campaigns).toHaveLength(1);
   expect(report.campaigns[0]).toMatchObject({active:false,revision:1,media:plan.media});
   expect((await send({op:"resume",revision:1})).status).toBe(200);
   expect(await db.prepare("SELECT active,public_replies,email_mode FROM campaigns").first()).toEqual({active:1,public_replies:"[]",email_mode:"none"});
 } finally {db.close()}
});
