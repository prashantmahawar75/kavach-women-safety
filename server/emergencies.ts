import { waitUntil } from '@vercel/functions';
import type { Express,RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from './db';
import { distanceMeters } from './safety';
import { routeEstimate } from './routing';
import { notify,notificationMode } from './notifications';
import { gpsPoint, manualPoint } from './tracking';
const point=gpsPoint;
const fail=(message:string,status=400):never=>{throw Object.assign(new Error(message),{status});};
const limits=new Map<string,{count:number;until:number}>();
export async function registerEmergencyRoutes(app:Express,auth:RequestHandler){
 await pool.query(`CREATE TABLE IF NOT EXISTS emergency_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id varchar NOT NULL REFERENCES users(id),helper_id varchar REFERENCES users(id),status text NOT NULL DEFAULT 'searching',latitude double precision NOT NULL,longitude double precision NOT NULL,accuracy double precision NOT NULL,captured_at timestamptz NOT NULL,contact_consent boolean NOT NULL DEFAULT false,helper_share_consent boolean NOT NULL DEFAULT false,created_at timestamptz DEFAULT now());
 CREATE UNIQUE INDEX IF NOT EXISTS emergency_active_user ON emergency_events(user_id) WHERE status IN ('searching','accepted');
 CREATE UNIQUE INDEX IF NOT EXISTS emergency_active_helper ON emergency_events(helper_id) WHERE status='accepted';
 CREATE TABLE IF NOT EXISTS emergency_offers(event_id uuid REFERENCES emergency_events(id),helper_id varchar REFERENCES users(id),status text DEFAULT 'pending',distance_meters integer,PRIMARY KEY(event_id,helper_id));
 CREATE TABLE IF NOT EXISTS emergency_messages(id bigserial PRIMARY KEY,event_id uuid REFERENCES emergency_events(id),recipient_id varchar REFERENCES users(id),phone text,channel text NOT NULL,message text NOT NULL,status text DEFAULT 'pending',detail text,created_at timestamptz DEFAULT now());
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
 async function queue(c:any,event:string,user:string,phone:string,message:string){for(const channel of ['sms','call'])await c.query('INSERT INTO emergency_messages(event_id,recipient_id,phone,channel,message) VALUES($1,$2,$3,$4,$5)',[event,user,phone,channel,message]);}
 const create=handler(async(req,c)=>{
  const consent = {contactConsent:z.boolean(),locationConsent:z.literal(true)};
  const data=z.union([gpsPoint.extend(consent),manualPoint.extend(consent)]).parse(req.body);
  const user=(await c.query('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];if(!user)fail('Account not found',404);
  const existing=(await c.query("SELECT * FROM emergency_events WHERE user_id=$1 AND status IN ('searching','accepted')",[user.id])).rows[0];if(existing)return {event:existing,reused:true};
  const event=(await c.query('INSERT INTO emergency_events(user_id,latitude,longitude,accuracy,captured_at,contact_consent,initial_source) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[user.id,data.latitude,data.longitude,data.source==='gps'?data.accuracy:0,data.source==='gps'?data.capturedAt:new Date().toISOString(),data.contactConsent,data.source])).rows[0];
  if (data.source === 'gps') await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('sos',$1,$2,true,$3,$4,$5,$6,now())", [event.id,user.id,data.latitude,data.longitude,data.accuracy,data.capturedAt]);
  const latRange=5000/111000,lngRange=5000/(111000*Math.max(.01,Math.cos(data.latitude*Math.PI/180)));
  const candidates=(await c.query(`SELECT h.*,u.full_name,u.phone FROM helpers h JOIN users u ON u.id=h.user_id WHERE h.approved AND h.available AND h.location_consent AND h.user_id<>$1 AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes' AND h.latitude BETWEEN $2 AND $3 AND h.longitude BETWEEN $4 AND $5 AND NOT EXISTS(SELECT 1 FROM help_bookings b WHERE b.helper_id=h.user_id AND b.status='accepted') AND NOT EXISTS(SELECT 1 FROM emergency_events e WHERE e.helper_id=h.user_id AND e.status='accepted')`,[user.id,data.latitude-latRange,data.latitude+latRange,data.longitude-lngRange,data.longitude+lngRange])).rows.map((h:any)=>({...h,distance:distanceMeters(data.latitude,data.longitude,+h.latitude,+h.longitude)})).filter((h:any)=>h.distance<=5000).sort((a:any,b:any)=>a.distance-b.distance).slice(0,5);
  const ranked=await Promise.all(candidates.map(async(h:any)=>({...h,route:await routeEstimate(h,data)})));ranked.sort((a:any,b:any)=>(a.route.etaMinutes??Infinity)-(b.route.etaMinutes??Infinity)||a.distance-b.distance);
  for(const h of ranked){await c.query('INSERT INTO emergency_offers(event_id,helper_id,distance_meters) VALUES($1,$2,$3)',[event.id,h.user_id,Math.round(h.distance)]);await queue(c,event.id,h.user_id,h.phone||'','Kavach: A nearby person requested help. Open the app to review and accept.');}
  if(data.contactConsent&&user.emergency_contact)await queue(c,event.id,user.id,user.emergency_contact,`Kavach SOS. ${user.full_name||user.username} needs help. Exact location: https://maps.google.com/?q=${data.latitude},${data.longitude}. Please contact them.`);
  return {event,helperCount:ranked.length,notificationMode:notificationMode()};
 },true);
 app.post('/api/emergencies',auth,create);app.post('/api/emergency',auth,create);
 app.post('/api/emergencies/helper-location',auth,handler(async(req,c)=>{
  const data=z.union([point.extend({available:z.boolean(),shareConsent:z.boolean()}),z.object({available:z.literal(false),shareConsent:z.literal(false)})]).parse(req.body);
  const h=(await c.query('SELECT * FROM helpers WHERE user_id=$1',[req.user.id])).rows[0];if(!h?.approved)fail('Approved helper account required',403);
  if(data.available&&h.blocked_until&&new Date(h.blocked_until)>new Date())fail('Helper account temporarily blocked',403);
  if(!data.available && !('latitude' in data)){await c.query('UPDATE helpers SET available=false,location_consent=false WHERE user_id=$1',[req.user.id]);await c.query("UPDATE emergency_events SET helper_share_consent=false WHERE helper_id=$1 AND status='accepted'",[req.user.id]);await c.query("UPDATE live_locations SET sharing=false,latitude=NULL,longitude=NULL,accuracy=NULL,captured_at=NULL,received_at=NULL WHERE kind='sos' AND user_id=$1 AND session_id IN (SELECT id FROM emergency_events WHERE helper_id=$1 AND status='accepted')",[req.user.id]);return {message:'Helper went offline'};}
  if(!('latitude' in data))fail('A recent GPS fix is required');
  if(!('latitude' in data))return;
  await c.query('UPDATE helpers SET latitude=$2,longitude=$3,location_accuracy=$4,location_captured_at=$5,location_consent=$6,available=$7,updated_at=now() WHERE user_id=$1',[req.user.id,data.latitude,data.longitude,data.accuracy,data.capturedAt,data.shareConsent,data.available]);
  if(!data.shareConsent){await c.query("UPDATE emergency_events SET helper_share_consent=false WHERE helper_id=$1 AND status='accepted'",[req.user.id]);await c.query("UPDATE live_locations SET sharing=false,latitude=NULL,longitude=NULL,accuracy=NULL,captured_at=NULL,received_at=NULL WHERE kind='sos' AND user_id=$1 AND session_id IN (SELECT id FROM emergency_events WHERE helper_id=$1 AND status='accepted')",[req.user.id]);}return {message:'Helper location updated'};
 },true));
 app.get('/api/emergencies',auth,handler(async(req,c)=>{
  const events=(await c.query(`SELECT e.*,u.full_name AS helper_name,h.latitude AS hlat,h.longitude AS hlng,h.captured_at AS htime,h.accuracy AS haccuracy,h.sharing AS hconsent FROM emergency_events e LEFT JOIN users u ON u.id=e.helper_id LEFT JOIN live_locations h ON h.kind='sos' AND h.session_id=e.id AND h.user_id=e.helper_id AND h.sharing AND h.received_at>now()-interval '90 seconds' WHERE e.user_id=$1 OR e.helper_id=$1 ORDER BY e.created_at DESC LIMIT 10`,[req.user.id])).rows;
  const offers=(await c.query(`SELECT o.event_id,o.distance_meters,e.created_at FROM emergency_offers o JOIN emergency_events e ON e.id=o.event_id WHERE o.helper_id=$1 AND o.status='pending' AND e.status='searching'`,[req.user.id])).rows;
  const messages=(await c.query('SELECT id,event_id,channel,status,detail FROM emergency_messages WHERE recipient_id=$1 ORDER BY id DESC LIMIT 20',[req.user.id])).rows;
  const output=[];
  for(const raw of events){const {hlat,hlng,htime,haccuracy,hconsent,...e}=raw;const fresh=htime&&Date.now()-new Date(htime).getTime()<120000;let route={etaMinutes:null as number|null,etaSource:'unavailable',distanceMeters:null as number|null};let helperLocation:{latitude:number;longitude:number;accuracy:number;capturedAt:string}|null=null;
   if(e.status==='accepted'&&hconsent&&fresh){helperLocation={latitude:+hlat,longitude:+hlng,accuracy:haccuracy,capturedAt:htime};route=await routeEstimate(helperLocation,e);}
   const nearby=e.user_id===req.user.id?(await c.query(`SELECT o.helper_id,u.full_name AS name,o.distance_meters,o.status FROM emergency_offers o JOIN users u ON u.id=o.helper_id WHERE o.event_id=$1 ORDER BY o.distance_meters`,[e.id])).rows:[];
   output.push({...e,helperLocation,route,nearby});
  }
  return {events:output,offers,messages,notificationMode:notificationMode()};
 }));
 app.post('/api/emergencies/:id/accept',auth,handler(async(req,c)=>{
  const {shareConsent}=z.object({shareConsent:z.boolean()}).parse(req.body);const id=z.string().uuid().parse(req.params.id);
  const offer=(await c.query("SELECT 1 FROM emergency_offers WHERE event_id=$1 AND helper_id=$2 AND status='pending'",[id,req.user.id])).rowCount;if(!offer)fail('Offer not available',403);
  const helper=(await c.query(`SELECT h.*,u.phone FROM helpers h JOIN users u ON u.id=h.user_id WHERE h.user_id=$1 AND h.approved AND h.available AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes'`,[req.user.id])).rows[0];if(!helper)fail('Fresh available helper location required',409);
  if((await c.query("SELECT 1 FROM emergency_events WHERE helper_id=$1 AND status='accepted' UNION ALL SELECT 1 FROM help_bookings WHERE helper_id=$1 AND status='accepted'",[req.user.id])).rowCount)fail('You already have an assignment',409);
  const e=(await c.query("UPDATE emergency_events SET status='accepted',helper_id=$2,helper_share_consent=$3 WHERE id=$1 AND status='searching' RETURNING *",[id,req.user.id,shareConsent])).rows[0];if(!e)fail('Another helper already accepted',409);
  if(shareConsent && helper.location_consent) await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('sos',$1,$2,true,$3,$4,$5,$6,now()) ON CONFLICT(kind,session_id,user_id) DO NOTHING",[id,req.user.id,helper.latitude,helper.longitude,helper.location_accuracy,helper.location_captured_at]);
  await c.query("UPDATE emergency_offers SET status=CASE WHEN helper_id=$2 THEN 'accepted' ELSE 'closed' END WHERE event_id=$1",[id,req.user.id]);
  await queue(c,id,req.user.id,helper.phone||'',`Kavach: Help request accepted. Meeting location: https://maps.google.com/?q=${e.latitude},${e.longitude}. Open the app for updates.`);
  return {message:'Accepted. The requester can now see the assignment.',event:e};
 },true));
 app.post('/api/emergencies/:id/close',auth,handler(async(req,c)=>{const id=z.string().uuid().parse(req.params.id);const e=(await c.query("UPDATE emergency_events SET status='closed',helper_share_consent=false WHERE id=$1 AND user_id=$2 AND status IN ('searching','accepted') RETURNING id",[id,req.user.id])).rows[0];if(!e)fail('Active emergency not found',404);await c.query("UPDATE emergency_offers SET status='closed' WHERE event_id=$1",[id]);await c.query("DELETE FROM live_locations WHERE kind='sos' AND session_id=$1",[id]);return {message:'Emergency closed'};},true));
 let busy=false;async function processJobs(){if(busy)return;busy=true;try{const jobs=await pool.query("UPDATE emergency_messages SET status='processing' WHERE id IN (SELECT id FROM emergency_messages WHERE status='pending' ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING *");for(const job of jobs.rows){const r=await notify(job.channel,job.phone,job.message);await pool.query('UPDATE emergency_messages SET status=$2,detail=$3 WHERE id=$1',[job.id,r.status,r.detail||'Provider accepted request; delivery not verified']);}}catch{console.error('Emergency notification worker failed; no automatic resend of uncertain requests');}finally{busy=false;}} if(!process.env.VERCEL) setInterval(processJobs,2000).unref();
}
