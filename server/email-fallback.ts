import type {Express,RequestHandler} from 'express';
import {randomBytes,createHash} from 'node:crypto';
import {z} from 'zod';
import {pool} from './db';
import {digestPhone,publicOrigin,type Delivery} from './providers';
import {emailReady,sendEmail} from './alerts';
import {scopeActive,scopeFromRow,type Scope} from './notification-scope';
const random=()=>randomBytes(24).toString('base64url'),hash=(s:string)=>createHash('sha256').update(s).digest('hex'),valid=(s:string)=>/^[A-Za-z0-9_-]{32}$/.test(s);
const headers=(res:any)=>res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});
const page=(res:any,title:string,body:string)=>headers(res).type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kavach | '+title+'</title><main><h1>'+title+'</h1>'+body+'</main></html>');
const kindSchema=z.enum(['guardian','helper']);
export async function registerEmailFallback(app:Express,auth:RequestHandler){
 await pool.query(`CREATE TABLE IF NOT EXISTS email_contacts(user_id varchar NOT NULL,kind text NOT NULL,email text NOT NULL,guardian_digest text,verify_hash text,verify_until timestamptz,requested_at timestamptz NOT NULL DEFAULT now(),verified_at timestamptz,opted_in boolean NOT NULL DEFAULT false,PRIMARY KEY(user_id,kind));
 CREATE UNIQUE INDEX IF NOT EXISTS unique_email_verify ON email_contacts(verify_hash) WHERE verify_hash IS NOT NULL;
 CREATE TABLE IF NOT EXISTS email_fallback_jobs(id bigserial PRIMARY KEY,kind text NOT NULL,scope_id uuid NOT NULL,recipient_id varchar NOT NULL,purpose text NOT NULL,status text NOT NULL DEFAULT 'pending',detail text,provider_sid text,link_hash text,stop_hash text,contact_kind text,contact_email_digest text,link_until timestamptz,claimed_at timestamptz,created_at timestamptz DEFAULT now(),UNIQUE(kind,scope_id,recipient_id,purpose));
 CREATE UNIQUE INDEX IF NOT EXISTS unique_email_link ON email_fallback_jobs(link_hash) WHERE link_hash IS NOT NULL;
 CREATE TABLE IF NOT EXISTS email_invite_limits(email_digest text PRIMARY KEY,requested_at timestamptz NOT NULL DEFAULT now());`);
 app.get('/api/email-contacts',auth,async(req,res)=>{try{const user=(req as any).user.id;const rows=(await pool.query("SELECT kind,email,verified_at,opted_in FROM email_contacts WHERE user_id=$1",[user])).rows;res.json({configured:emailReady()&&!!publicOrigin(),contacts:rows});}catch{res.sendStatus(503);}});
 app.post('/api/email-contacts',auth,async(req,res)=>{
  const input=z.object({kind:kindSchema,email:z.string().trim().email().max(254).transform(v=>v.toLowerCase()),permission:z.literal(true)}).safeParse(req.body),base=publicOrigin();
  if(!input.success){res.status(400).json({message:'A valid email and permission to send a verification invitation are required.'});return;}
  if(!emailReady()||!base){res.status(503).json({message:'Email verification is unavailable until the service is configured.'});return;}
  const id=(req as any).user.id,{kind,email}=input.data,c=await pool.connect();const token=random();
  try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(7142028)');
   const u=(await c.query('SELECT emergency_contact FROM users WHERE id=$1',[id])).rows[0];if(!u){await c.query('ROLLBACK');res.sendStatus(403);return;}
   const gd=kind==='guardian'?digestPhone(u.emergency_contact||''):null;
   if(kind==='guardian'&&!gd){await c.query('ROLLBACK');res.status(400).json({message:'Save a valid Indian trusted-contact phone first.'});return;}
   const existing=(await c.query("SELECT requested_at FROM email_contacts WHERE user_id=$1 AND kind=$2",[id,kind])).rows[0];
   const recent=existing&&Date.now()-Date.parse(existing.requested_at)<600000;
   const lim=(await c.query("INSERT INTO email_invite_limits(email_digest) VALUES($1) ON CONFLICT(email_digest) DO UPDATE SET requested_at=now() WHERE email_invite_limits.requested_at<now()-interval '1 hour' RETURNING email_digest",[hash(email)])).rowCount;
   if(recent||!lim){await c.query('ROLLBACK');res.status(429).json({message:'A verification invitation was requested recently. Wait before trying again.'});return;}
   await c.query("INSERT INTO email_contacts(user_id,kind,email,guardian_digest,verify_hash,verify_until) VALUES($1,$2,$3,$4,$5,now()+interval '30 minutes') ON CONFLICT(user_id,kind) DO UPDATE SET email=excluded.email,guardian_digest=excluded.guardian_digest,verify_hash=excluded.verify_hash,verify_until=excluded.verify_until,verified_at=NULL,opted_in=false,requested_at=now()",[id,kind,email,gd,hash(token)]);await c.query('COMMIT');
   const r=await sendEmail(email,'Confirm Kavach notification consent','A Kavach account requested permission to send you fallback safety notifications. No emergency details are included. If you agree, open this link and confirm; otherwise ignore it. The link expires in 30 minutes. '+base+'/api/email-consent/'+token);
   res.status(r.status==='queued'?202:503).json({message:r.status==='queued'?'Invitation queued. The recipient must open the link and explicitly consent.':'Invitation could not be confirmed. Email remains unverified.'});
  }catch{await c.query('ROLLBACK').catch(()=>{});res.sendStatus(503);}finally{c.release();}
 });
 app.delete('/api/email-contacts/:kind',auth,async(req,res)=>{const k=kindSchema.safeParse(req.params.kind);if(!k.success){res.sendStatus(400);return;}try{await pool.query("UPDATE email_contacts SET opted_in=false,verified_at=NULL,verify_hash=NULL,verify_until=NULL WHERE user_id=$1 AND kind=$2",[(req as any).user.id,k.data]);res.sendStatus(204);}catch{res.sendStatus(503);}});
 app.get('/api/email-consent/:token',async(req,res)=>{headers(res);if(!valid(req.params.token)){res.sendStatus(404);return;}try{const a=await pool.query("SELECT 1 FROM email_contacts WHERE verify_hash=$1 AND verify_until>now()",[hash(req.params.token)]);if(!a.rowCount){res.sendStatus(404);return;}page(res,'Confirm fallback email','<p>Allow Kavach to send this email address emergency fallback messages when phone delivery fails. This does not authorize sharing precise live location. You can stop future messages.</p><form method="post"><button type="submit">I agree to receive these messages</button></form>');}catch{res.sendStatus(503);}});
 app.post('/api/email-consent/:token',async(req,res)=>{headers(res);if(!valid(req.params.token)){res.sendStatus(404);return;}try{const a=await pool.query("UPDATE email_contacts SET verified_at=now(),opted_in=true,verify_hash=NULL,verify_until=NULL WHERE verify_hash=$1 AND verify_until>now()",[hash(req.params.token)]);if(!a.rowCount){res.sendStatus(404);return;}page(res,'Email consent confirmed','<p>You opted into fallback alerts. This is not an emergency service subscription.</p>');}catch{res.sendStatus(503);}});
 // The recipient must still have the same verified, opted-in address.
 async function eligibleLink(token:string,stop=false){
  const column=stop?'stop_hash':'link_hash';
  const r=await pool.query("SELECT j.*,c.verified_at,c.opted_in,c.email,c.guardian_digest,u.emergency_contact FROM email_fallback_jobs j JOIN email_contacts c ON c.user_id=j.recipient_id AND c.kind=j.contact_kind JOIN users u ON u.id=j.recipient_id WHERE j."+column+"=$1 AND j.created_at>now()-interval '30 days'",[hash(token)]);
  const row=r.rows[0];if(!row||row.contact_email_digest!==hash(row.email+'|'+new Date(row.verified_at||0).toISOString()))return null;
  if(stop)return row;
  if(!row.opted_in||!row.verified_at||new Date(row.link_until).getTime()<=Date.now()||row.contact_kind==='guardian'&&row.guardian_digest!==digestPhone(row.emergency_contact||'')||!await scopeActive(scopeFromRow(row)))return null;
  return row;
 }
 app.get('/api/email-alert/:token',async(req,res)=>{headers(res);if(!valid(req.params.token)){res.sendStatus(404);return;}try{const r=await eligibleLink(req.params.token);if(!r){res.status(404).send('This alert has expired, been revoked or is no longer active.');return;}
   if(r.purpose!=='guardian'){page(res,'Kavach help alert','<p>An active community help request is available to you. Sign in to Kavach to review your assignment and authorized meeting point.</p><p><a href="/">Open Kavach</a></p>');return;}
   const p=(await pool.query("SELECT e.latitude,e.longitude,e.accuracy,e.initial_source,e.guardian_live_consent,l.latitude AS live_lat,l.longitude AS live_lng,l.accuracy AS live_accuracy,l.captured_at AS live_time FROM emergency_events e LEFT JOIN live_locations l ON l.kind='sos' AND l.session_id=e.id AND l.user_id=e.user_id AND l.sharing AND l.received_at>now()-interval '90 seconds' AND l.captured_at>now()-interval '120 seconds' WHERE e.id=$1 AND e.contact_consent AND e.status IN ('searching','accepted')",[r.scope_id])).rows[0];
   if(!p){res.sendStatus(404);return;}page(res,'Shared meeting point',locationHtml(p));
  }catch{res.sendStatus(503);}});
 app.get('/api/email-stop/:token',async(req,res)=>{headers(res);if(!valid(req.params.token)){res.sendStatus(404);return;}try{if(!await eligibleLink(req.params.token,true)){res.sendStatus(404);return;}page(res,'Stop Kavach fallback emails','<form method="post"><button type="submit">Revoke email consent</button></form>');}catch{res.sendStatus(503);}});
 app.post('/api/email-stop/:token',async(req,res)=>{headers(res);if(!valid(req.params.token)){res.sendStatus(404);return;}try{const r=await eligibleLink(req.params.token,true);if(!r){res.sendStatus(404);return;}await pool.query("UPDATE email_contacts SET opted_in=false,verified_at=NULL,verify_hash=NULL,verify_until=NULL WHERE user_id=$1 AND kind=$2 AND email=$3",[r.recipient_id,r.contact_kind,r.email]);page(res,'Email consent revoked','<p>Future fallback email alerts to this address have been disabled.</p>');}catch{res.sendStatus(503);}});
}
export function locationHtml(p:any){
 const live=!!p.guardian_live_consent&&p.live_lat!=null&&p.live_lng!=null&&p.live_time&&Date.now()-Date.parse(p.live_time)<120000;
 const a=Number(live?p.live_lat:p.latitude),b=Number(live?p.live_lng:p.longitude),accuracy=Math.round(Number(live?p.live_accuracy:p.accuracy));const coords=a.toFixed(5)+', '+b.toFixed(5);
 return '<p>'+(live?'Recent location update (±'+accuracy+' m); it can become stale. Refresh to check for updates.':'Fixed meeting point, not live tracking. '+(p.initial_source==='gps'?'Reported accuracy: ±'+accuracy+' m.':'Selected manually.'))+'</p><p>'+coords+'</p><p><a rel="noreferrer" href="https://maps.google.com/?q='+encodeURIComponent(coords)+'">Open in Google Maps</a></p><p>Contact the sender directly. This is not emergency-service dispatch. Location links can be forwarded; do not share them further.</p>';
}
export async function queueEmailFallback(s:Scope,r:Delivery){
 if(!['failed','unavailable'].includes(r.status)||notificationDisabledForPolicy(r)||!await scopeActive(s))return;
 await pool.query('INSERT INTO email_fallback_jobs(kind,scope_id,recipient_id,purpose) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[s.kind,s.id,s.recipient,s.purpose]);
}
function notificationDisabledForPolicy(r:Delivery){return process.env.NOTIFICATION_MODE!=='live'||r.detail==='Request no longer active.';}
export async function drainEmailFallback(){
 await pool.query("UPDATE email_fallback_jobs SET status='unknown',detail='Email attempt interrupted; not automatically resent.' WHERE status='processing' AND claimed_at<now()-interval '1 minute'");
 const jobs=await pool.query("WITH p AS (SELECT id FROM email_fallback_jobs WHERE status='pending' ORDER BY id LIMIT 6 FOR UPDATE SKIP LOCKED) UPDATE email_fallback_jobs j SET status='processing',claimed_at=now() FROM p WHERE j.id=p.id RETURNING j.*");
 await Promise.all(jobs.rows.map(async j=>{
   const s=scopeFromRow(j),kind=s.purpose==='guardian'?'guardian':'helper';
   const eligible=async()=>{const a=(await pool.query("SELECT c.*,u.emergency_contact FROM email_contacts c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 AND c.kind=$2 AND c.verified_at IS NOT NULL AND c.opted_in",[s.recipient,kind])).rows[0];return a&&(kind!=='guardian'||a.guardian_digest===digestPhone(a.emergency_contact||''))?a:null;};
   const stop=async(status:string,detail:string)=>pool.query("UPDATE email_fallback_jobs SET status=$2,detail=$3 WHERE id=$1 AND status='processing'",[j.id,status,detail]);
   if(!await scopeActive(s)){await stop('cancelled','Request is no longer active.');return;}
   const contact=await eligible(),base=publicOrigin();
   if(!contact||!emailReady()||!base){await stop('unavailable','No verified opted-in fallback address or email service.');return;}
   const t=random(),u=random();await pool.query("UPDATE email_fallback_jobs SET link_hash=$2,stop_hash=$3,link_until=now()+interval '30 minutes',contact_kind=$4,contact_email_digest=$5 WHERE id=$1",[j.id,hash(t),hash(u),kind,hash(contact.email+'|'+new Date(contact.verified_at).toISOString())]);
   const again=await eligible();if(!await scopeActive(s)||!again||again.email!==contact.email||Date.parse(again.verified_at)!==Date.parse(contact.verified_at)){await stop('cancelled','Request or recipient consent is no longer active.');return;}
   const r=await sendEmail(contact.email,'Kavach fallback safety alert','Phone delivery was unsuccessful for an active Kavach request. Review the alert for up to 30 minutes: '+base+'/api/email-alert/'+t+'\nStop these emails: '+base+'/api/email-stop/'+u+'\nThis is not an emergency service dispatch.');await pool.query("UPDATE email_fallback_jobs SET status=$2,detail=$3,provider_sid=$4 WHERE id=$1 AND status='processing'",[j.id,r.status,r.detail,r.sid||null]);
 }));
}
