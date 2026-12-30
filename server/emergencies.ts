import {queueWhatsApp,drainWhatsAppJobs,revokeWhatsAppEvent,whatsappLinkActive} from './whatsapp';
import {locationHtml} from './email-fallback';
import {digestPhone,publicOrigin} from './providers';
import {randomBytes,createHash} from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import type { Express,RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from './db';
import { rankHelpers, routeEstimate, searchBounds } from './routing';
import { distanceMeters } from './safety';
import { notificationMode,channelReadiness } from './notifications';
import { drainEmergencyJobs } from './dispatch';
import { gpsPoint, manualPoint } from './tracking';
const point=gpsPoint;
const fail=(message:string,status=400):never=>{throw Object.assign(new Error(message),{status});};
const limits=new Map<string,{count:number;until:number}>();
export async function registerEmergencyRoutes(app:Express,auth:RequestHandler){
 await pool.query(`CREATE TABLE IF NOT EXISTS emergency_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id varchar NOT NULL REFERENCES users(id),helper_id varchar REFERENCES users(id),status text NOT NULL DEFAULT 'searching',latitude double precision NOT NULL,longitude double precision NOT NULL,accuracy double precision NOT NULL,captured_at timestamptz NOT NULL,contact_consent boolean NOT NULL DEFAULT false,helper_share_consent boolean NOT NULL DEFAULT false,created_at timestamptz DEFAULT now());
 CREATE UNIQUE INDEX IF NOT EXISTS emergency_active_user ON emergency_events(user_id) WHERE status IN ('searching','accepted');
 CREATE UNIQUE INDEX IF NOT EXISTS emergency_active_helper ON emergency_events(helper_id) WHERE status='accepted';
 CREATE TABLE IF NOT EXISTS emergency_offers(event_id uuid REFERENCES emergency_events(id),helper_id varchar REFERENCES users(id),status text DEFAULT 'pending',distance_meters integer,PRIMARY KEY(event_id,helper_id));
 ALTER TABLE emergency_offers ADD COLUMN IF NOT EXISTS eta_minutes integer;
 CREATE TABLE IF NOT EXISTS emergency_messages(id bigserial PRIMARY KEY,event_id uuid REFERENCES emergency_events(id),recipient_id varchar REFERENCES users(id),phone text,channel text NOT NULL,message text NOT NULL,status text DEFAULT 'pending',detail text,created_at timestamptz DEFAULT now());
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS last_matched_at timestamptz;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS rematch_reason text;
 ALTER TABLE helpers ADD COLUMN IF NOT EXISTS presence_at timestamptz;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS whatsapp_requested boolean NOT NULL DEFAULT false;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS guardian_contact_digest text;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS guardian_live_consent boolean NOT NULL DEFAULT false;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS contact_link_hash text;
 ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS contact_link_until timestamptz;
 CREATE UNIQUE INDEX IF NOT EXISTS contact_link_once ON emergency_events(contact_link_hash) WHERE contact_link_hash IS NOT NULL;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'legacy';
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS priority smallint NOT NULL DEFAULT 20;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS lease_until timestamptz;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS provider_name text;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS provider_reference text;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS recipient_digest text;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS provider_sid text;
 ALTER TABLE emergency_messages ADD COLUMN IF NOT EXISTS checked_at timestamptz;
 CREATE UNIQUE INDEX IF NOT EXISTS emergency_message_once ON emergency_messages(event_id,recipient_id,channel,purpose) WHERE purpose<>'legacy';
 CREATE INDEX IF NOT EXISTS emergency_pending_jobs ON emergency_messages(priority,id) WHERE status='pending';
 ALTER TABLE helpers ADD COLUMN IF NOT EXISTS availability_epoch integer NOT NULL DEFAULT 0;
 ALTER TABLE helpers ADD COLUMN IF NOT EXISTS location_accuracy double precision;
 ALTER TABLE helpers ADD COLUMN IF NOT EXISTS location_captured_at timestamptz;
 ALTER TABLE helpers ADD COLUMN IF NOT EXISTS location_consent boolean DEFAULT false;
 CREATE INDEX IF NOT EXISTS helper_position ON helpers(latitude,longitude) WHERE approved AND available;
 `);
 const handler=(fn:(req:any,c:any)=>Promise<any>,mutation=false):RequestHandler=>async(req,res)=>{
  const user=(req as any).user;const key=user.id+':'+req.path;const now=Date.now();
  if(mutation){const l=limits.get(key);if(l&&l.until>now&&l.count>=30){res.status(429).json({message:'Too many requests. Please wait a minute.'});return;}limits.set(key,{count:l&&l.until>now?l.count+1:1,until:l&&l.until>now?l.until:now+60000});if(limits.size>10000)for(const [k,v]of Array.from(limits.entries()))if(v.until<now)limits.delete(k);}
  const c=await pool.connect();try{await c.query('BEGIN');if(mutation)await c.query('SELECT pg_advisory_xact_lock(7142026)');const value=await fn(req,c);await c.query('COMMIT');if(process.env.VERCEL)waitUntil(processJobs());res.setHeader('Cache-Control','no-store');res.json(value);}catch(e:any){await c.query('ROLLBACK');res.status(e instanceof z.ZodError?400:e.status||500).json({message:e instanceof z.ZodError?'Valid recent GPS coordinates, accuracy, timestamp and consent are required':e.status?e.message:'Emergency action failed'});}finally{c.release();}
 };
 async function queue(c:any,event:string,user:string,phone:string,message:string,purpose:'guardian'|'offer'|'assignment'){for(const channel of ['sms','call'])await c.query('INSERT INTO emergency_messages(event_id,recipient_id,phone,channel,message,purpose,priority) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[event,user,phone,channel,message,purpose,purpose==='guardian'?0:20]);}
 async function match(c:any,event:any) {
  await c.query("UPDATE emergency_events SET last_matched_at=clock_timestamp() WHERE id=$1",[event.id]);
  await c.query(`UPDATE emergency_offers o SET status='expired' WHERE o.event_id=$1 AND o.status='pending' AND NOT EXISTS(
   SELECT 1 FROM helpers h WHERE h.user_id=o.helper_id AND h.available AND h.approved AND h.location_consent AND h.location_accuracy<=250 AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes'
   AND power(sin(radians(h.latitude-$2::float8)/2),2)+cos(radians(h.latitude))*cos(radians($2::float8))*power(sin(radians(h.longitude-$3::float8)/2),2)<=power(sin(5000.0/(2*6371000)),2)
   AND NOT EXISTS(SELECT 1 FROM emergency_events busy WHERE busy.helper_id=h.user_id AND busy.status='accepted') AND NOT EXISTS(SELECT 1 FROM help_bookings busy WHERE busy.helper_id=h.user_id AND busy.status='accepted'))`,[event.id,event.latitude,event.longitude]);
  if(event.initial_source==='gps' && event.accuracy>250)return 0;
  const n=await c.query("SELECT count(*)::int AS count FROM emergency_offers WHERE event_id=$1 AND status='pending'",[event.id]);
  const slots=Math.max(0,5-n.rows[0].count);if(!slots)return 5;
  const candidates=(await c.query(`SELECT h.*,u.full_name,u.phone FROM helpers h JOIN users u ON u.id=h.user_id WHERE h.approved AND h.available AND h.location_consent AND h.location_accuracy<=250 AND h.user_id<>$1 AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes' AND h.latitude BETWEEN $2 AND $3 AND h.longitude BETWEEN $4 AND $5 AND NOT EXISTS(SELECT 1 FROM emergency_offers x WHERE x.event_id=$6 AND x.helper_id=h.user_id AND x.status IN ('pending','accepted','declined')) AND NOT EXISTS(SELECT 1 FROM help_bookings b WHERE b.helper_id=h.user_id AND b.status='accepted') AND NOT EXISTS(SELECT 1 FROM emergency_events e WHERE e.helper_id=h.user_id AND e.status='accepted')`,[event.user_id,...searchBounds(event),event.id])).rows;
  const ranked=await rankHelpers<any>(candidates,event);
  for(const h of ranked.slice(0,slots)){await c.query(`INSERT INTO emergency_offers(event_id,helper_id,distance_meters,eta_minutes) VALUES($1,$2,$3,$4) ON CONFLICT(event_id,helper_id) DO UPDATE SET status='pending',distance_meters=excluded.distance_meters,eta_minutes=excluded.eta_minutes`,[event.id,h.user_id,Math.round(h.distance),h.route.etaMinutes]);await queue(c,event.id,h.user_id,h.phone||'','Kavach: A nearby person requested help. Open the app to review and accept.','offer');}
  return n.rows[0].count+Math.min(slots,ranked.length);
 }
 const create=handler(async(req,c)=>{
  const consent = {contactConsent:z.boolean(),locationConsent:z.literal(true),liveConsent:z.boolean().optional(),guardianLiveConsent:z.boolean().optional(),whatsappConsent:z.boolean().optional()};
  const data=z.union([gpsPoint.extend(consent),manualPoint.extend(consent)]).parse(req.body);
  const user=(await c.query('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];if(!user)fail('Account not found',404);
  const existing=(await c.query("SELECT * FROM emergency_events WHERE user_id=$1 AND status IN ('searching','accepted')",[user.id])).rows[0];if(existing){delete existing.guardian_contact_digest;delete existing.contact_link_hash;delete existing.contact_link_until;return {event:existing,reused:true,helperCount:existing.status==='searching'?await match(c,existing):1};}
  const contactRequested=data.contactConsent||data.whatsappConsent===true;
  const event=(await c.query('INSERT INTO emergency_events(user_id,latitude,longitude,accuracy,captured_at,contact_consent,initial_source,guardian_live_consent,guardian_contact_digest,whatsapp_requested) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',[user.id,data.latitude,data.longitude,data.source==='gps'?data.accuracy:0,data.source==='gps'?data.capturedAt:new Date().toISOString(),contactRequested,data.source,contactRequested&&data.guardianLiveConsent===true&&data.liveConsent===true,contactRequested?digestPhone(user.emergency_contact||''):null,data.whatsappConsent===true])).rows[0];
  if (data.source === 'gps' && data.liveConsent===true) await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('sos',$1,$2,true,$3,$4,$5,$6,now())", [event.id,user.id,data.latitude,data.longitude,data.accuracy,data.capturedAt]);
  if(data.contactConsent&&user.emergency_contact){
    let message='Kavach: Your trusted contact requested help. Please contact them directly.';
    const base=publicOrigin();
    if(base){
      const token=randomBytes(21).toString('base64url');await c.query("UPDATE emergency_events SET contact_link_hash=$2,contact_link_until=now()+interval '30 minutes' WHERE id=$1",[event.id,createHash('sha256').update(token).digest('hex')]);
      message='Kavach: View trusted-contact alert '+base+'/api/contact-location/'+token;
    }
    await queue(c,event.id,user.id,user.emergency_contact,message,'guardian');
  }
  if(data.whatsappConsent===true)await queueWhatsApp(c,event.id,user.id,user.emergency_contact||'');
  delete event.guardian_contact_digest;return {event,helperCount:await match(c,event),notificationMode:notificationMode(),channelReadiness:channelReadiness()};
 },true);
 app.get('/api/contact-location/:token',async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"});
  try{if(!(/^[a-zA-Z0-9_-]{28}$/.test(req.params.token)||/^[a-zA-Z0-9_-]{43}$/.test(req.params.token))){res.sendStatus(404);return;}
   const r=await pool.query("SELECT e.latitude,e.longitude,e.accuracy,e.initial_source,e.guardian_live_consent,e.guardian_contact_digest,u.emergency_contact,l.latitude AS live_lat,l.longitude AS live_lng,l.accuracy AS live_accuracy,l.captured_at AS live_time FROM emergency_events e JOIN users u ON u.id=e.user_id LEFT JOIN live_locations l ON l.kind='sos' AND l.session_id=e.id AND l.user_id=e.user_id AND l.sharing AND l.received_at>now()-interval '90 seconds' AND l.captured_at>now()-interval '120 seconds' WHERE e.status IN ('searching','accepted') AND e.contact_consent AND e.contact_link_hash=$1 AND e.contact_link_until>now()",[createHash('sha256').update(req.params.token).digest('hex')]);
   if(!r.rowCount||r.rows[0].guardian_contact_digest&&r.rows[0].guardian_contact_digest!==digestPhone(r.rows[0].emergency_contact||'')){res.status(404).send('This location link is no longer available. Contact the sender directly.');return;}
   res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kavach | Shared meeting point</title><main><h1>Shared meeting point</h1>'+locationHtml(r.rows[0])+'</main>');

  }catch{res.sendStatus(503);}
 });
 app.post('/api/emergencies',auth,create);app.post('/api/emergency',auth,create);
 const updateAvailability=handler(async(req,c)=>{
  const data=z.union([point.extend({available:z.boolean(),shareConsent:z.boolean(),epoch:z.number().int().min(0).optional()}),z.object({available:z.literal(false),shareConsent:z.literal(false)})]).parse(req.body);
  const h=(await c.query('SELECT * FROM helpers WHERE user_id=$1',[req.user.id])).rows[0];if(!h?.approved)fail('Approved helper account required',403);
  if(data.available&&h.blocked_until&&new Date(h.blocked_until)>new Date())fail('Helper account temporarily blocked',403);
  if(!data.available || !data.shareConsent){
    await c.query('UPDATE helpers SET availability_epoch=availability_epoch+CASE WHEN available OR location_consent THEN 1 ELSE 0 END,available=false,location_consent=false,latitude=NULL,longitude=NULL,location_accuracy=NULL,location_captured_at=now() WHERE user_id=$1',[req.user.id]);
    await c.query("UPDATE emergency_events SET helper_share_consent=false WHERE helper_id=$1 AND status='accepted'",[req.user.id]);
    await c.query("UPDATE live_locations SET sharing=false,latitude=NULL,longitude=NULL,accuracy=NULL,captured_at=NULL,received_at=NULL WHERE user_id=$1 AND ((kind='sos' AND session_id IN (SELECT id FROM emergency_events WHERE helper_id=$1 AND status='accepted')) OR (kind='booking' AND session_id IN (SELECT id FROM help_bookings WHERE helper_id=$1 AND status='accepted')))",[req.user.id]);
    await c.query("UPDATE emergency_offers SET status='offline' WHERE helper_id=$1 AND status IN ('pending','accepted')",[req.user.id]);
    const released=await c.query("UPDATE emergency_events SET status='searching',accepted_at=NULL,rematch_reason='Your helper went offline. Looking for another.',helper_id=NULL,helper_share_consent=false WHERE helper_id=$1 AND status='accepted' RETURNING *",[req.user.id]);
    for(const e of released.rows){await c.query("DELETE FROM live_locations WHERE kind='sos' AND session_id=$1 AND user_id=$2",[e.id,req.user.id]);await match(c,e);}
    return {message:'Helper went offline'};
  }
  if(!('latitude' in data))fail('A recent GPS fix is required');
  if(!('latitude' in data))return;
  if((data.epoch??0)!==h.availability_epoch)fail('Availability changed. Refresh before going online again.',409);
  if(data.accuracy>250)fail('GPS accuracy must be within 250 metres for matching. Retry in a clearer area.');
  if(h.location_captured_at && new Date(h.location_captured_at).getTime()>Date.parse(data.capturedAt))fail('A newer helper location is already active.',409);
  await c.query('UPDATE helpers SET latitude=$2,longitude=$3,location_accuracy=$4,location_captured_at=$5,location_consent=$6,available=$7,updated_at=now(),presence_at=now() WHERE user_id=$1',[req.user.id,data.latitude,data.longitude,data.accuracy,data.capturedAt,data.shareConsent,data.available]);
  const open=await c.query("SELECT * FROM emergency_events WHERE status='searching' AND latitude BETWEEN $1 AND $2 AND longitude BETWEEN $3 AND $4 ORDER BY created_at DESC LIMIT 25",searchBounds(data));
  for(const event of open.rows)await match(c,event);
  return {message:'Helper location updated'};
 },true);
 app.post('/api/help/presence',auth,async(req,res)=>{try{await pool.query("UPDATE helpers SET presence_at=clock_timestamp() WHERE user_id=$1 AND approved AND available AND (presence_at IS NULL OR presence_at<now()-interval '10 seconds')",[(req as any).user.id]);res.sendStatus(204);}catch{res.sendStatus(503);}});
 app.post('/api/emergencies/helper-location',auth,updateAvailability);
 app.post('/api/help/availability',auth,updateAvailability);
 app.get('/api/emergencies',auth,handler(async(req,c)=>{
  const events=(await c.query(`SELECT e.*,u.full_name AS helper_name,(e.status='accepted' AND GREATEST(hp.presence_at,hp.location_captured_at,e.accepted_at,e.created_at)<now()-interval '90 seconds') AS helper_quiet,h.latitude AS hlat,h.longitude AS hlng,h.captured_at AS htime,h.accuracy AS haccuracy,h.sharing AS hconsent FROM emergency_events e LEFT JOIN users u ON u.id=e.helper_id LEFT JOIN helpers hp ON hp.user_id=e.helper_id LEFT JOIN live_locations h ON h.kind='sos' AND h.session_id=e.id AND h.user_id=e.helper_id AND h.sharing AND h.received_at>now()-interval '90 seconds' WHERE e.user_id=$1 OR e.helper_id=$1 ORDER BY e.created_at DESC LIMIT 10`,[req.user.id])).rows;
  const offers=(await c.query(`SELECT o.event_id,o.distance_meters,o.eta_minutes,e.created_at FROM emergency_offers o JOIN emergency_events e ON e.id=o.event_id WHERE o.helper_id=$1 AND o.status='pending' AND e.status='searching'`,[req.user.id])).rows;
  const messages=(await c.query("SELECT id::text,event_id,channel,status,detail,purpose,created_at FROM emergency_messages WHERE recipient_id=$1 UNION ALL SELECT 'email-'||id,scope_id,'email',status,detail,purpose,created_at FROM email_fallback_jobs WHERE kind='sos' AND recipient_id=$1 UNION ALL SELECT 'wa-'||event_id,event_id,'whatsapp',status,detail,'guardian',created_at FROM whatsapp_jobs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 40",[req.user.id])).rows;
  const output=[];
  for(const raw of events){const {hlat,hlng,htime,haccuracy,hconsent,contact_link_hash,contact_link_until,guardian_contact_digest,...e}=raw;const fresh=htime&&Date.now()-new Date(htime).getTime()<120000;let route={etaMinutes:null as number|null,etaSource:'unavailable',distanceMeters:null as number|null};let helperLocation:{latitude:number;longitude:number;accuracy:number;capturedAt:string}|null=null;
   if(e.status==='accepted'&&hconsent&&fresh){helperLocation={latitude:+hlat,longitude:+hlng,accuracy:haccuracy,capturedAt:htime};route=await routeEstimate(helperLocation,e);}
   const nearby=e.user_id===req.user.id?(await c.query(`SELECT o.helper_id,u.full_name AS name,o.distance_meters,o.eta_minutes,o.status FROM emergency_offers o JOIN users u ON u.id=o.helper_id WHERE o.event_id=$1 ORDER BY o.eta_minutes NULLS LAST,o.distance_meters`,[e.id])).rows:[];
   if(e.status==='closed'){delete e.latitude;delete e.longitude;delete e.accuracy;delete e.captured_at;}output.push({...e,helperLocation,route,nearby});
  }
  return {events:output,offers,messages,notificationMode:notificationMode(),channelReadiness:channelReadiness()};
 }));
 app.post('/api/emergencies/:id/guardian-live',auth,handler(async(req,c)=>{
   const id=z.string().uuid().parse(req.params.id),{enabled}=z.object({enabled:z.boolean()}).parse(req.body);
   const e=(await c.query("SELECT * FROM emergency_events WHERE id=$1 AND user_id=$2 AND status IN ('searching','accepted') FOR UPDATE",[id,req.user.id])).rows[0];if(!e)fail('Active request not found.',404);
   if(enabled){const sharing=(await c.query("SELECT 1 FROM live_locations WHERE kind='sos' AND session_id=$1 AND user_id=$2 AND sharing=true",[id,req.user.id])).rowCount;
     const hasLink=!!e.contact_link_hash&&!!e.contact_link_until&&Date.parse(e.contact_link_until)>Date.now()||await whatsappLinkActive(c,id,req.user.id);
     if(!e.contact_consent||!hasLink||!sharing)fail('An active trusted-contact link and moving GPS sharing are required. Re-enable moving GPS explicitly first.',409);
   }
   await c.query("UPDATE emergency_events SET guardian_live_consent=$2 WHERE id=$1",[id,enabled]);
   return {message:enabled?'Recent GPS updates can now be viewed by holders of the temporary contact link.':'Trusted-contact moving location stopped. The fixed point remains until link expiry or closure.'};
 },true));
 app.post('/api/emergencies/:id/revoke-contact',auth,handler(async(req,c)=>{
   const id=z.string().uuid().parse(req.params.id);
   const result=await c.query("UPDATE emergency_events SET guardian_live_consent=false,contact_consent=false,contact_link_hash=NULL,contact_link_until=NULL WHERE id=$1 AND user_id=$2 AND status IN ('searching','accepted')",[id,req.user.id]);if(!result.rowCount)fail('Active request not found.',404);
   await c.query("UPDATE emergency_messages SET status='cancelled',phone=NULL,message='',detail='Trusted contact permission revoked' WHERE event_id=$1 AND purpose='guardian' AND status IN ('pending','leased')",[id]);
   await revokeWhatsAppEvent(c,id);
   return {message:'Trusted-contact links revoked. Already viewed or in-flight content cannot be recalled.'};
 },true));
 app.post('/api/emergencies/:id/meeting-point',auth,handler(async(req,c)=>{
   const id=z.string().uuid().parse(req.params.id),p=z.union([gpsPoint,manualPoint]).parse(req.body);
   if(p.source==='gps' && p.accuracy>250)fail('The fix is still approximate. Choose a map pin or try GPS again.');
   const q=await c.query("UPDATE emergency_events SET latitude=$3,longitude=$4,accuracy=$5,captured_at=$6,initial_source=$7 WHERE id=$1 AND user_id=$2 AND status='searching' RETURNING *",[id,req.user.id,p.latitude,p.longitude,p.source==='manual'?0:p.accuracy,p.source==='manual'?new Date():p.capturedAt,p.source]);
   if(!q.rowCount)fail('You can change the meeting point only on your own searching request.',409);
   await c.query("UPDATE emergency_offers SET status='expired' WHERE event_id=$1 AND status='pending'",[id]);
   const count=await match(c,q.rows[0]);return {helperCount:count,message:'Meeting point updated'};
 },true));
 app.post('/api/emergencies/:id/decline',auth,handler(async(req,c)=>{const id=z.string().uuid().parse(req.params.id);
   const row=await c.query("UPDATE emergency_offers SET status='declined' WHERE event_id=$1 AND helper_id=$2 AND status='pending' RETURNING event_id",[id,req.user.id]);if(!row.rowCount)fail('Offer no longer available',409);
   const e=await c.query("SELECT * FROM emergency_events WHERE id=$1 AND status='searching'",[id]);if(e.rowCount)await match(c,e.rows[0]);return {message:'Offer declined'};
 },true));
 app.post('/api/emergencies/:id/accept',auth,handler(async(req,c)=>{
  const {shareConsent}=z.object({shareConsent:z.boolean()}).parse(req.body);const id=z.string().uuid().parse(req.params.id);
  const offer=(await c.query("SELECT 1 FROM emergency_offers WHERE event_id=$1 AND helper_id=$2 AND status='pending'",[id,req.user.id])).rowCount;if(!offer)fail('Offer not available',403);
  const helper=(await c.query(`SELECT h.*,u.phone FROM helpers h JOIN users u ON u.id=h.user_id WHERE h.user_id=$1 AND h.approved AND h.available AND h.location_consent AND h.location_accuracy<=250 AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes'`,[req.user.id])).rows[0];if(!helper)fail('Fresh available helper location required',409);
  const origin=(await c.query("SELECT latitude,longitude FROM emergency_events WHERE id=$1 AND status='searching'",[id])).rows[0];
  if(!origin||distanceMeters(helper.latitude,helper.longitude,origin.latitude,origin.longitude)>5000)fail('This offer is no longer nearby or active.',409);
  if((await c.query("SELECT 1 FROM emergency_events WHERE helper_id=$1 AND status='accepted' UNION ALL SELECT 1 FROM help_bookings WHERE helper_id=$1 AND status='accepted'",[req.user.id])).rowCount)fail('You already have an assignment',409);
  const e=(await c.query("UPDATE emergency_events SET status='accepted',accepted_at=clock_timestamp(),rematch_reason=NULL,helper_id=$2,helper_share_consent=$3 WHERE id=$1 AND status='searching' RETURNING *",[id,req.user.id,shareConsent])).rows[0];if(!e)fail('Another helper already accepted',409);
  if(shareConsent && helper.location_consent) await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('sos',$1,$2,true,$3,$4,$5,$6,now()) ON CONFLICT(kind,session_id,user_id) DO NOTHING",[id,req.user.id,helper.latitude,helper.longitude,helper.location_accuracy,helper.location_captured_at]);
  await c.query("UPDATE emergency_offers SET status='expired' WHERE helper_id=$2 AND event_id<>$1 AND status='pending'",[id,req.user.id]);
  await c.query("UPDATE emergency_offers SET status=CASE WHEN helper_id=$2 THEN 'accepted' ELSE 'closed' END WHERE event_id=$1 AND status='pending'",[id,req.user.id]);
  await queue(c,id,req.user.id,helper.phone||'','Kavach: Help request accepted. Open the app to view the meeting point.','assignment');
  delete e.guardian_contact_digest;delete e.contact_link_hash;delete e.contact_link_until;return {message:'Accepted. The requester can now see the assignment.',event:e};
 },true));
 app.post('/api/emergencies/:id/close',auth,handler(async(req,c)=>{const id=z.string().uuid().parse(req.params.id);const e=(await c.query("UPDATE emergency_events SET status='closed',helper_share_consent=false,guardian_live_consent=false,contact_link_hash=NULL,contact_link_until=NULL WHERE id=$1 AND user_id=$2 AND status IN ('searching','accepted') RETURNING id",[id,req.user.id])).rows[0];if(!e)fail('Active emergency not found',404);await c.query("UPDATE emergency_offers SET status='closed' WHERE event_id=$1",[id]);await c.query("DELETE FROM live_locations WHERE kind='sos' AND session_id=$1",[id]);await c.query("UPDATE emergency_messages SET status=CASE WHEN status='processing' THEN 'unknown' ELSE 'cancelled' END,detail=CASE WHEN status='processing' THEN 'In flight at closure; carrier outcome unknown.' ELSE 'Request closed before dispatch' END,phone=NULL,message='',lease_until=NULL WHERE event_id=$1 AND status IN ('pending','leased','processing')",[id]);await revokeWhatsAppEvent(c,id);return {message:'Emergency closed'};},true));
 async function recoverSilentAssignments(){
  const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(7142026)');
    const stale=(await c.query(`SELECT e.* FROM emergency_events e LEFT JOIN helpers h ON h.user_id=e.helper_id WHERE e.status='accepted' AND GREATEST(h.presence_at,h.location_captured_at,e.accepted_at,e.created_at)<now()-interval '3 minutes' ORDER BY e.created_at LIMIT 20 FOR UPDATE OF e SKIP LOCKED`)).rows;
    for(const e of stale){await c.query("UPDATE emergency_offers SET status='offline' WHERE event_id=$1 AND helper_id=$2",[e.id,e.helper_id]);
     await c.query("DELETE FROM live_locations WHERE kind='sos' AND session_id=$1 AND user_id=$2",[e.id,e.helper_id]);
     const released=(await c.query("UPDATE emergency_events SET status='searching',helper_id=NULL,accepted_at=NULL,helper_share_consent=false,rematch_reason='Your helper stopped checking in. Looking for another.' WHERE id=$1 RETURNING *",[e.id])).rows[0];
     await c.query("INSERT INTO help_inbox(user_id,message) VALUES($1,'Your previous SOS assignment was released because Kavach lost contact with this device. Check your current assignments before proceeding.')",[e.helper_id]);await match(c,released);
    }
    const waiting=(await c.query("SELECT * FROM emergency_events WHERE status='searching' AND (last_matched_at IS NULL OR last_matched_at<now()-interval '30 seconds') ORDER BY last_matched_at NULLS FIRST,created_at LIMIT 15 FOR UPDATE SKIP LOCKED")).rows;
    for(const e of waiting)await match(c,e);
    await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }
 const processJobs=async()=>{await Promise.all([drainEmergencyJobs(),drainWhatsAppJobs()]);await recoverSilentAssignments();};
 app.get('/api/internal/dispatch',async(req,res)=>{
  if(!process.env.CRON_SECRET || req.headers.authorization!=='Bearer '+process.env.CRON_SECRET){res.sendStatus(401);return;}
  try{await processJobs();res.set('Cache-Control','no-store').json({ok:true});}catch{res.status(503).json({ok:false});}
 });
 if(!process.env.VERCEL)setInterval(()=>void processJobs().catch(()=>console.error('Emergency worker unavailable')),2000).unref();
}
