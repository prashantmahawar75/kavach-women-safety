import type {Express,Request,RequestHandler} from 'express';
import type {PoolClient} from 'pg';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {pool} from './db';
import {indiaMobile,digestPhone,publicOrigin} from './providers';
import {approvedTemplate,allowedRecipient,bsuidDigest,constantString,providerKey,sendWhatsAppTemplate,transitionWhatsAppStatus,validMessageId,validOpaqueLink,validRef,verifyMetaSignature,whatsappConfig,type WAStatus,type WhatsAppConfig} from './whatsapp-provider';
import {queueEmailFallback,drainEmailFallback,locationHtml} from './email-fallback';
import type {Scope} from './notification-scope';
type DB=Pick<PoolClient,'query'>|typeof pool;
const random=()=>randomBytes(24).toString('base64url'),hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const WEBHOOK='/api/providers/whatsapp/webhook';
export function isWhatsAppWebhook(req:any){return req.method==='POST'&&String(req.url||'').split('?')[0]===WEBHOOK;}
function webhookConfig(){const e=process.env;return /^\d{6,30}$/.test(e.WHATSAPP_WABA_ID||'')&&/^\d{6,30}$/.test(e.WHATSAPP_PHONE_NUMBER_ID||'')&&(e.WHATSAPP_APP_SECRET?.length||0)>=16&&(e.WHATSAPP_VERIFY_TOKEN?.length||0)>=24?{wabaId:e.WHATSAPP_WABA_ID!,phoneId:e.WHATSAPP_PHONE_NUMBER_ID!,secret:e.WHATSAPP_APP_SECRET!,verify:e.WHATSAPP_VERIFY_TOKEN!}:null;}
const headers=(res:any)=>res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"});
const page=(res:any,title:string,body:string)=>headers(res).type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kavach | '+title+'</title><main><h1>'+title+'</h1>'+body+'</main></html>');
async function transaction<T>(fn:(c:PoolClient)=>Promise<T>){const c=await pool.connect();try{await c.query('BEGIN');const v=await fn(c);await c.query('COMMIT');return v;}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}}
const lock=(db:DB)=>db.query('SELECT pg_advisory_xact_lock(7142030)');
const scope=(j:any):Scope=>({kind:'sos',id:j.event_id,recipient:j.user_id,purpose:'guardian'});
const statusDetail:Record<string,string>={sent:'Meta reported sent. Recipient delivery and help are not confirmed.',delivered:'Meta reported device delivery. Help is not confirmed.',read:'Meta reported displayed/read. No human acknowledgement or rescue is confirmed.',failed:'Meta reported failed WhatsApp delivery.'};
function time(raw:unknown){if(typeof raw!=='string'||!/^\d{10,12}$/.test(raw))return null;const ms=Number(raw)*1000;return Number.isFinite(ms)&&ms<=Date.now()+300000&&ms>=Date.now()-8*86400000?ms:null;}

async function consentFor(db:DB,user:string,phone:string,c:WhatsAppConfig){
 const d=digestPhone(phone);if(!d||!allowedRecipient(c,phone))return null;
 return (await db.query("SELECT * FROM whatsapp_contacts WHERE user_id=$1 AND recipient_digest=$2 AND consent_id IS NOT NULL AND opted_in AND verified_at IS NOT NULL AND waba_id=$3 AND phone_id=$4 AND mode=$5",[user,d,c.wabaId,c.phoneId,c.mode])).rows[0]||null;
}
async function stopForUser(db:DB,user:string){
 await db.query("UPDATE whatsapp_contacts SET opted_in=false,verified_at=NULL,invite_hash=NULL,invite_until=NULL,consent_id=NULL WHERE user_id=$1",[user]);
 await db.query("UPDATE whatsapp_jobs SET link_hash=NULL,link_until=NULL,status=CASE WHEN status IN ('pending','retry') THEN 'cancelled' ELSE status END,detail=CASE WHEN status IN ('pending','retry') THEN 'WhatsApp consent revoked before submission.' ELSE detail END WHERE user_id=$1",[user]);
}
export async function revokeWhatsAppEvent(db:DB,event:string){
 await db.query("UPDATE whatsapp_jobs SET link_hash=NULL,link_until=NULL,status=CASE WHEN status IN ('pending','retry') THEN 'cancelled' ELSE status END,detail=CASE WHEN status IN ('pending','retry') THEN 'Request closed or contact link revoked.' ELSE detail END WHERE event_id=$1",[event]);
}

export async function queueWhatsApp(db:DB,event:string,user:string,phone:string){
 const config=whatsappConfig(),contact=config?await consentFor(db,user,phone,config):null;
 const d=digestPhone(phone);
 await db.query("INSERT INTO whatsapp_jobs(event_id,user_id,recipient_digest,bsuid_digest,consent_id,waba_id,phone_id,mode,status,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(event_id) DO NOTHING",
 [event,user,d,contact?.bsuid_digest||null,contact?.consent_id||null,config?.wabaId||null,config?.phoneId||null,config?.mode||null,contact?'pending':'unavailable',contact?'Waiting for online WhatsApp submission.':'WhatsApp is not configured or this recipient has not verified and opted in.']);
}
async function eligibleJob(db:DB,j:any,c:WhatsAppConfig,forSend:boolean){
 if(!j.consent_id||j.waba_id!==c.wabaId||j.phone_id!==c.phoneId||j.mode!==c.mode)return null;
 const row=(await db.query("SELECT e.*,u.emergency_contact,w.bsuid_digest AS current_bsuid,w.recipient_digest AS current_digest FROM emergency_events e JOIN users u ON u.id=e.user_id JOIN whatsapp_contacts w ON w.user_id=e.user_id AND w.consent_id=$3 AND w.opted_in AND w.verified_at IS NOT NULL WHERE e.id=$1 AND e.user_id=$2 AND e.status IN ('searching','accepted') AND e.contact_consent AND e.whatsapp_requested AND w.waba_id=$4 AND w.phone_id=$5 AND w.mode=$6",[j.event_id,j.user_id,j.consent_id,c.wabaId,c.phoneId,c.mode])).rows[0];
 if(!row||j.recipient_digest!==row.guardian_contact_digest||j.recipient_digest!==row.current_digest||j.recipient_digest!==digestPhone(row.emergency_contact||'')||!allowedRecipient(c,row.emergency_contact)||j.bsuid_digest&&row.current_bsuid!==j.bsuid_digest)return null;
 if(forSend&&Date.now()-Date.parse(row.created_at)>120000)return null;
 return row;
}
export async function whatsappLinkActive(db:DB,event:string,user:string){
 const c=whatsappConfig();if(!c)return false;
 const row=(await db.query("SELECT * FROM whatsapp_jobs WHERE event_id=$1 AND user_id=$2 AND link_hash IS NOT NULL AND link_until>now() AND status IN ('processing','queued','sent','delivered','read','unknown')",[event,user])).rows[0];
 return !!row&&!!await eligibleJob(db,row,c,false);
}

export async function registerWhatsAppRoutes(app:Express,auth:RequestHandler){
 await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_contacts(user_id varchar PRIMARY KEY,recipient_digest text NOT NULL,bsuid_digest text,consent_id uuid,waba_id text NOT NULL,phone_id text NOT NULL,mode text NOT NULL,opted_in boolean NOT NULL DEFAULT false,verified_at timestamptz,invite_hash text,invite_until timestamptz,requested_at timestamptz NOT NULL DEFAULT now());
 CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_invite_once ON whatsapp_contacts(invite_hash) WHERE invite_hash IS NOT NULL;
 CREATE TABLE IF NOT EXISTS whatsapp_jobs(event_id uuid PRIMARY KEY,user_id varchar NOT NULL,recipient_digest text,bsuid_digest text,consent_id uuid,waba_id text,phone_id text,mode text,status text NOT NULL DEFAULT 'pending',detail text,attempt_ref uuid,provider_key text,attempt_count integer NOT NULL DEFAULT 0,attempt_started_at timestamptz,lease_until timestamptz,next_at timestamptz NOT NULL DEFAULT now(),ttl_seconds integer,link_hash text,link_until timestamptz,receipt_at timestamptz,fallback_decided boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
 CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_attempt_once ON whatsapp_jobs(attempt_ref) WHERE attempt_ref IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_message_once ON whatsapp_jobs(provider_key) WHERE provider_key IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_link_once ON whatsapp_jobs(link_hash) WHERE link_hash IS NOT NULL;
 CREATE TABLE IF NOT EXISTS whatsapp_inbound_seen(message_key text PRIMARY KEY,created_at timestamptz DEFAULT now());`);
 app.get('/api/whatsapp-consent',auth,async(req,res)=>{headers(res);try{
  const user=(req as any).user.id,c=whatsappConfig(),u=(await pool.query('SELECT emergency_contact FROM users WHERE id=$1',[user])).rows[0];
  const phone=u?.emergency_contact||'',configured=!!c,allowed=!!c&&allowedRecipient(c,phone),verified=allowed&&!!await consentFor(pool,user,phone,c!);
  const p=(await pool.query("SELECT invite_until FROM whatsapp_contacts WHERE user_id=$1 AND invite_hash IS NOT NULL AND invite_until>now()",[user])).rows[0];
  res.json({configured,mode:c?.mode||'disabled',allowed,verified,pending:!!p});
 }catch{res.sendStatus(503);}});
 app.post('/api/whatsapp-consent/invite',auth,async(req,res)=>{headers(res);const c=whatsappConfig();if(!c){res.status(503).json({message:'WhatsApp is unavailable until the business configuration and approved-use-case setup are complete.'});return;}
  const user=(req as any).user.id,token=random();
  try{const v=await transaction(async db=>{
   await db.query('SELECT pg_advisory_xact_lock(7142026)');await lock(db);const u=(await db.query('SELECT emergency_contact FROM users WHERE id=$1',[user])).rows[0],phone=u?.emergency_contact||'',digest=digestPhone(phone);
   if(!digest||!allowedRecipient(c,phone))return {status:400,message:'The saved trusted-contact number is not eligible for this WhatsApp mode.'};
   const old=(await db.query('SELECT * FROM whatsapp_contacts WHERE user_id=$1 FOR UPDATE',[user])).rows[0];
   if(old&&Date.now()-Date.parse(old.requested_at)<60000)return {status:429,message:'Wait one minute before generating another invitation.'};
   await stopForUser(db,user);
   await db.query("INSERT INTO whatsapp_contacts(user_id,recipient_digest,bsuid_digest,waba_id,phone_id,mode,invite_hash,invite_until,requested_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '20 minutes',now()) ON CONFLICT(user_id) DO UPDATE SET recipient_digest=excluded.recipient_digest,bsuid_digest=excluded.bsuid_digest,waba_id=excluded.waba_id,phone_id=excluded.phone_id,mode=excluded.mode,invite_hash=excluded.invite_hash,invite_until=excluded.invite_until,requested_at=now(),consent_id=NULL,opted_in=false,verified_at=NULL",[user,digest,old?.recipient_digest===digest&&old?.waba_id===c.wabaId?old.bsuid_digest:null,c.wabaId,c.phoneId,c.mode,hash(token)]);
   return {status:201,url:c.origin+'/api/whatsapp-join/'+token,message:'Share this invitation yourself with your trusted contact. Kavach has sent no message.'};
  });res.status(v.status).json(v);}catch{res.sendStatus(503);}
 });
 app.delete('/api/whatsapp-consent',auth,async(req,res)=>{headers(res);try{await transaction(async db=>{await lock(db);await stopForUser(db,(req as any).user.id);});res.sendStatus(204);}catch{res.sendStatus(503);}});
 app.get('/api/whatsapp-join/:token',async(req,res)=>{headers(res);const c=whatsappConfig();if(!c||!validOpaqueLink(req.params.token)){res.sendStatus(404);return;}
  try{const row=(await pool.query("SELECT w.*,u.emergency_contact FROM whatsapp_contacts w JOIN users u ON u.id=w.user_id WHERE w.invite_hash=$1 AND w.invite_until>now() AND w.waba_id=$2 AND w.phone_id=$3 AND w.mode=$4",[hash(req.params.token),c.wabaId,c.phoneId,c.mode])).rows[0];
   if(!row||row.recipient_digest!==digestPhone(row.emergency_contact||'')||!allowedRecipient(c,row.emergency_contact)){res.status(404).send('This invitation expired or is no longer eligible.');return;}
   const url='https://wa.me/'+c.businessNumber+'?text='+encodeURIComponent('KAVACH AGREE '+req.params.token);
   page(res,'Opt in to Kavach WhatsApp check-ins','<p>Kavach ('+(c.mode==='test'?'prototype testing only':'private trusted-contact check-ins')+') asks permission to send you occasional WhatsApp messages when the person who invited you requests support. These messages are online only; Kavach cannot provide emergency dispatch, and delivery is not guaranteed.</p><p>If you agree, open WhatsApp using the button and send the prefilled consent message from the invited phone number. Opening this page or WhatsApp alone does not consent. Reply STOP to revoke. Ignore this invitation if you do not agree.</p><p><a rel="noreferrer" href="'+url+'">Open WhatsApp to explicitly opt in</a></p><p>Emergency services in India: <a href="tel:112">Call 112 directly</a>.</p>');
  }catch{res.sendStatus(503);}
 });
 app.get('/api/whatsapp-alert/:token',async(req,res)=>{headers(res);const c=whatsappConfig();if(!c||!validOpaqueLink(req.params.token)){res.sendStatus(404);return;}
  try{const j=(await pool.query("SELECT * FROM whatsapp_jobs WHERE link_hash=$1 AND link_until>now() AND status IN ('processing','queued','sent','delivered','read','unknown')",[hash(req.params.token)])).rows[0];
   if(!j||!await eligibleJob(pool,j,c,false)){res.status(404).send('This check-in link has expired or been revoked.');return;}
   const p=(await pool.query("SELECT e.latitude,e.longitude,e.accuracy,e.initial_source,e.guardian_live_consent,l.latitude AS live_lat,l.longitude AS live_lng,l.accuracy AS live_accuracy,l.captured_at AS live_time FROM emergency_events e LEFT JOIN live_locations l ON l.kind='sos' AND l.session_id=e.id AND l.user_id=e.user_id AND l.sharing AND l.received_at>now()-interval '90 seconds' AND l.captured_at>now()-interval '120 seconds' WHERE e.id=$1 AND e.contact_consent AND e.status IN ('searching','accepted')",[j.event_id])).rows[0];if(!p){res.sendStatus(404);return;}
   const stop='https://wa.me/'+c.businessNumber+'?text=STOP';
   page(res,'Private Kavach check-in','<p>Contact the person directly. WhatsApp requires internet. Kavach is not an emergency service; call <a href="tel:112">112</a> for emergencies in India.</p>'+locationHtml(p)+'<p><a rel="noreferrer" href="'+stop+'">Open WhatsApp and send STOP to opt out</a></p>');
  }catch{res.sendStatus(503);}
 });
 app.get(WEBHOOK,(req,res)=>{headers(res);const c=webhookConfig(),mode=req.query['hub.mode'],verify=req.query['hub.verify_token'],challenge=req.query['hub.challenge'];
   if(!c||mode!=='subscribe'||typeof verify!=='string'||!constantString(c.verify,verify)||typeof challenge!=='string'||!/^\d{1,32}$/.test(challenge)){res.sendStatus(403);return;}res.type('text/plain').send(challenge);
 });
 app.post(WEBHOOK,async(req:Request,res)=>{headers(res);const c=webhookConfig(),raw=req.body,sig=req.get('X-Hub-Signature-256')||'';
  if(!c||!verifyMetaSignature(raw,sig,c.secret)){res.sendStatus(403);return;}
  let body:any;try{body=JSON.parse(raw.toString('utf8'));}catch{res.sendStatus(400);return;}
  try{
   if(body?.object!=='whatsapp_business_account'||!Array.isArray(body.entry)){res.sendStatus(200);return;}
   for(const entry of body.entry){if(entry.id!==c.wabaId||!Array.isArray(entry.changes))continue;
    for(const change of entry.changes){const v=change.value;if(change.field!=='messages'||v?.messaging_product!=='whatsapp'||v?.metadata?.phone_number_id!==c.phoneId)continue;
     if(Array.isArray(v.messages))for(const m of v.messages){if(m?.type==="system")await applyIdentityChange(m,c);else await applyInbound(m,c);}
     if(Array.isArray(v.statuses))for(const s of v.statuses)await applyStatus(s,c);
    }
   }
   res.sendStatus(200);
  }catch{res.sendStatus(503);}
 });
}
async function applyIdentityChange(m:any,w:{wabaId:string;phoneId:string}){
 const at=time(m?.timestamp);
 if(m?.group_id||!validMessageId(m?.id)||!at||!['user_changed_number','user_changed_user_id'].includes(m.system?.type))return;
 // Meta's signed system message provides the previous BSUID; old phone can also be present.
 // Revoke the old identity, never migrate or authorize the new one automatically.
 const previous=bsuidDigest(m.system.previous_user_id);
 const from=typeof m.from==='string'?digestPhone(m.from):null;
 if(!previous&&!from)return;
 await transaction(async db=>{
  await db.query('SELECT pg_advisory_xact_lock(7142026)');await lock(db);
  const first=await db.query("INSERT INTO whatsapp_inbound_seen(message_key) VALUES($1) ON CONFLICT DO NOTHING RETURNING message_key",[providerKey(m.id)]);if(!first.rowCount)return;
  const targets=(await db.query("SELECT user_id FROM whatsapp_contacts WHERE waba_id=$1 AND phone_id=$2 AND (($3::text IS NOT NULL AND bsuid_digest=$3::text) OR ($4::text IS NOT NULL AND recipient_digest=$4::text)) AND $5::double precision>=floor(extract(epoch FROM COALESCE(verified_at,requested_at)))",[w.wabaId,w.phoneId,previous,from,at/1000])).rows;
  for(const r of targets){await stopForUser(db,r.user_id);await db.query("UPDATE whatsapp_contacts SET bsuid_digest=NULL WHERE user_id=$1",[r.user_id]);}
 });
}
async function applyInbound(m:any,w:{wabaId:string;phoneId:string}){
 if(m?.group_id||m?.type!=='text'||!validMessageId(m.id)||typeof m.text?.body!=='string')return;
 const at=time(m.timestamp),txt=m.text.body.trim();if(!at||txt.length>300)return;
 const d=typeof m.from==='string'?digestPhone(m.from):null,bs=bsuidDigest(m.from_user_id);if(!d&&!bs)return;
 const stop=/^(?:(?:please\s+)?(?:stop|unsubscribe|cancel|opt\s*out)(?:\s+(?:kavach|messages|alerts))?[.!]?|स्टॉप|बंद|मत भेजो)$/i.test(txt),join=/^KAVACH AGREE ([A-Za-z0-9_-]{32})$/.exec(txt);
 if(!stop&&!join)return;
 await transaction(async db=>{
  await db.query('SELECT pg_advisory_xact_lock(7142026)');await lock(db);const first=await db.query("INSERT INTO whatsapp_inbound_seen(message_key) VALUES($1) ON CONFLICT DO NOTHING RETURNING message_key",[providerKey(m.id)]);if(!first.rowCount)return;
  if(stop){const rows=(await db.query("SELECT user_id FROM whatsapp_contacts WHERE waba_id=$1 AND phone_id=$2 AND (($3::text IS NOT NULL AND recipient_digest=$3::text) OR ($4::text IS NOT NULL AND bsuid_digest=$4::text))",[w.wabaId,w.phoneId,d,bs])).rows;for(const r of rows)await stopForUser(db,r.user_id);return;}
  const c=whatsappConfig();if(!c||!join||Date.now()-at>20*60000)return;
  const a=(await db.query("SELECT w.*,u.emergency_contact FROM whatsapp_contacts w JOIN users u ON u.id=w.user_id WHERE invite_hash=$1 AND invite_until>now() AND w.waba_id=$2 AND w.phone_id=$3 AND w.mode=$4 FOR UPDATE OF w",[hash(join[1]),w.wabaId,w.phoneId,c.mode])).rows[0];
  if(!a||at<Math.floor(Date.parse(a.requested_at)/1000)*1000||a.recipient_digest!==digestPhone(a.emergency_contact||'')||!allowedRecipient(c,a.emergency_contact)||(!d&&!a.bsuid_digest)||d&&d!==a.recipient_digest||!d&&bs!==a.bsuid_digest||a.bsuid_digest&&bs&&bs!==a.bsuid_digest)return;
  await db.query("UPDATE whatsapp_contacts SET opted_in=true,verified_at=LEAST(now(),to_timestamp($4::double precision)),consent_id=$2,invite_hash=NULL,invite_until=NULL,bsuid_digest=COALESCE($3::text,bsuid_digest) WHERE user_id=$1",[a.user_id,randomUUID(),bs,at/1000]);
 });
}
async function applyStatus(s:any,w:{wabaId:string;phoneId:string}){
 if(!validMessageId(s?.id)||!['sent','delivered','read','failed'].includes(s?.status)||s.recipient_type==='group')return;
 const at=time(s.timestamp),d=typeof s.recipient_id==='string'?digestPhone(s.recipient_id):null,bs=bsuidDigest(s.recipient_user_id),ref=s.biz_opaque_callback_data;if(!at||(!d&&!bs)||ref!==undefined&&!validRef(ref))return;
 const key=providerKey(s.id);
 await transaction(async db=>{
  await lock(db);
  const matched=(await db.query("SELECT * FROM whatsapp_jobs WHERE waba_id=$1 AND phone_id=$2 AND (provider_key=$3 OR ($4::uuid IS NOT NULL AND attempt_ref=$4::uuid)) FOR UPDATE",[w.wabaId,w.phoneId,key,ref||null])).rows;if(matched.length!==1)return;const row=matched[0];
  if(!row||!row.attempt_started_at||at<Math.floor(Date.parse(row.attempt_started_at)/1000)*1000||row.provider_key&&row.provider_key!==key||ref&&row.attempt_ref!==ref||d&&d!==row.recipient_digest||!d&&(!row.bsuid_digest||bs!==row.bsuid_digest))return;
  if(row.bsuid_digest&&bs&&bs!==row.bsuid_digest){const current=(await db.query("SELECT 1 FROM whatsapp_contacts WHERE user_id=$1 AND consent_id=$2",[row.user_id,row.consent_id])).rowCount;if(current){await stopForUser(db,row.user_id);await db.query("UPDATE whatsapp_contacts SET bsuid_digest=NULL WHERE user_id=$1",[row.user_id]);}return;}
  if(row.status==='pending')return;
  // Do not promote a missing phone to a new identity. Bind an authenticated BSUID only with matching phone.
  if(d&&bs&&!row.bsuid_digest){await db.query("UPDATE whatsapp_jobs SET bsuid_digest=$2 WHERE event_id=$1",[row.event_id,bs]);await db.query("UPDATE whatsapp_contacts SET bsuid_digest=$3 WHERE user_id=$1 AND consent_id=$2 AND bsuid_digest IS NULL",[row.user_id,row.consent_id,bs]);}
  const next=transitionWhatsAppStatus(row.status as WAStatus,s.status);
  if(next!==row.status||!row.provider_key)await db.query("UPDATE whatsapp_jobs SET status=$2,detail=CASE WHEN status<>$2 THEN $3 ELSE detail END,provider_key=COALESCE(provider_key,$4),receipt_at=GREATEST(COALESCE(receipt_at,to_timestamp(0)),to_timestamp($5)),lease_until=NULL WHERE event_id=$1",[row.event_id,next,statusDetail[next]||row.detail,key,at/1000]);
 });
}
export async function drainWhatsAppJobs(){
 const c=whatsappConfig();
 // Pending requests age out; only an explicit rate-limit retry can return from processing to retry.
 await pool.query("UPDATE whatsapp_jobs SET status='unknown',detail='WhatsApp worker interrupted; outcome unknown. Not resent.',lease_until=NULL WHERE status='processing' AND lease_until<now()");
 await pool.query("UPDATE whatsapp_jobs SET status='unknown',detail='WhatsApp delivered status was not confirmed before template expiry. No automatic resend.',lease_until=NULL WHERE status IN ('queued','sent') AND attempt_started_at IS NOT NULL AND ttl_seconds IS NOT NULL AND attempt_started_at+(ttl_seconds+60)*interval '1 second'<now()");
 await pool.query("UPDATE whatsapp_jobs j SET status='expired',detail='The private check-in became stale before submission.',link_hash=NULL,link_until=NULL FROM emergency_events e WHERE j.event_id=e.id AND j.status IN ('pending','retry') AND e.created_at<now()-interval '2 minutes'");
 await pool.query("UPDATE whatsapp_jobs j SET status='cancelled',detail='Request closed before WhatsApp submission.',link_hash=NULL,link_until=NULL FROM emergency_events e WHERE j.event_id=e.id AND j.status IN ('pending','retry') AND (e.status='closed' OR NOT e.contact_consent)");
 await pool.query("UPDATE whatsapp_contacts SET invite_hash=NULL,invite_until=NULL WHERE invite_until<=now()");
 await pool.query("UPDATE whatsapp_jobs SET link_hash=NULL,link_until=NULL WHERE link_until<=now()");
 await pool.query("DELETE FROM whatsapp_inbound_seen WHERE created_at<now()-interval '9 days'");
 if(!c){await pool.query("UPDATE whatsapp_jobs SET status='unavailable',detail='WhatsApp is currently disabled.' WHERE status IN ('pending','retry')");return;}
 const jobs=(await pool.query(`WITH picked AS (SELECT event_id FROM whatsapp_jobs WHERE status IN ('pending','retry') AND next_at<=now() AND attempt_count<2 ORDER BY created_at LIMIT 4 FOR UPDATE SKIP LOCKED) UPDATE whatsapp_jobs j SET status='processing',attempt_count=attempt_count+1,attempt_started_at=now(),lease_until=now()+interval '40 seconds',attempt_ref=NULL,link_hash=NULL,link_until=NULL FROM picked p WHERE j.event_id=p.event_id RETURNING j.*`)).rows;
 await Promise.all(jobs.map(async j=>{
  const finish=(status:string,detail:string)=>pool.query("UPDATE whatsapp_jobs SET status=$2,detail=$3,lease_until=NULL WHERE event_id=$1 AND status='processing' AND attempt_count=$4",[j.event_id,status,detail,j.attempt_count]);
  try{
   if(!await eligibleJob(pool,j,c,true)){await finish('cancelled','Request or WhatsApp consent no longer eligible.');return;}
   const ttl=await approvedTemplate(c);if(!ttl){await finish('unavailable','Meta template is unverified, paused, wrong type or not configured with a short delivery lifetime. No message sent.');return;}
   const ref=randomUUID(),token=random();
   const saved=await pool.query("UPDATE whatsapp_jobs SET attempt_ref=$2,link_hash=$3,link_until=now()+interval '30 minutes',ttl_seconds=$4,attempt_started_at=clock_timestamp() WHERE event_id=$1 AND status='processing' AND attempt_count=$5 RETURNING event_id",[j.event_id,ref,hash(token),ttl,j.attempt_count]);if(!saved.rowCount)return;
   const eligible=await eligibleJob(pool,j,c,true);if(!eligible){await finish('cancelled','Request or WhatsApp consent ended before submission.');await pool.query("UPDATE whatsapp_jobs SET link_hash=NULL,link_until=NULL WHERE event_id=$1",[j.event_id]);return;}
   const r=await sendWhatsAppTemplate(c,eligible.emergency_contact,token,ref),provider=r.messageId?providerKey(r.messageId):null;
   // A signed receipt may already have arrived; never overwrite its stronger state.
   const retry=r.status==='retry'&&j.attempt_count<2;
   await pool.query("UPDATE whatsapp_jobs SET status=CASE WHEN status='processing' THEN $2 ELSE status END,detail=CASE WHEN status='processing' THEN $3 ELSE detail END,provider_key=COALESCE(provider_key,$4),lease_until=NULL,next_at=CASE WHEN status='processing' AND $2::text='retry' THEN now()+interval '30 seconds' ELSE next_at END,link_hash=CASE WHEN status='processing' AND $2::text IN ('retry','failed','unavailable') THEN NULL ELSE link_hash END,link_until=CASE WHEN status='processing' AND $2::text IN ('retry','failed','unavailable') THEN NULL ELSE link_until END WHERE event_id=$1 AND attempt_ref=$5 AND (provider_key IS NULL OR $4::text IS NULL OR provider_key=$4::text)",[j.event_id,retry?'retry':r.status==='retry'?'failed':r.status,r.status==='retry'&&!retry?'Meta rejected both bounded rate-limit submissions.':r.detail,provider,ref]);
  }catch{await finish('unknown','WhatsApp submission could not be confirmed; not resent.');}
 }));
 // The existing email fallback is independent and already deduplicates scope/recipient.
 const failures=(await pool.query("SELECT j.* FROM whatsapp_jobs j JOIN emergency_events e ON e.id=j.event_id WHERE j.status='failed' AND NOT j.fallback_decided AND e.created_at>now()-interval '30 minutes' LIMIT 20")).rows;
 for(const j of failures){if(await eligibleJob(pool,j,c,false))await queueEmailFallback(scope(j),{status:'failed',detail:'Definite WhatsApp submission or delivery failure.'});await pool.query('UPDATE whatsapp_jobs SET fallback_decided=true WHERE event_id=$1',[j.event_id]);}
 if(failures.length)await drainEmailFallback();
}
