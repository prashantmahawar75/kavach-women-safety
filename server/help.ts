import {queueEmailFallback,drainEmailFallback} from './email-fallback';
import {scopeActive,type Scope} from './notification-scope';
import {distanceMeters as distanceCheck} from './safety';
import { waitUntil } from '@vercel/functions';
import { notify,reconcile } from './notifications';
import type { Express, RequestHandler } from 'express';
import { pool } from './db';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { rankHelpers, searchBounds } from './routing';
import { gpsPoint } from './tracking';

const location = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };
async function transaction<T>(fn: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
async function credit(c: PoolClient, user: string, amount: number, kind: string, reference: string) {
  const inserted = await c.query('INSERT INTO wallet_entries(user_id,amount,kind,reference) VALUES($1,$2,$3,$4) ON CONFLICT(reference) DO NOTHING RETURNING id', [user,amount,kind,reference]);
  if (!inserted.rowCount) return;
  const result = await c.query('UPDATE wallets SET balance=balance+$2 WHERE user_id=$1 AND balance+$2>=0 RETURNING balance', [user,amount]);
  if (!result.rowCount) fail('Insufficient wallet balance');
}
async function dispatch(c: PoolClient, booking: any) {
  const target = {latitude:booking.latitude,longitude:booking.longitude};
  const candidates = await c.query(`SELECT h.* FROM helpers h WHERE h.approved AND h.available AND h.location_consent AND h.location_accuracy<=250
    AND h.user_id<>$1 AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND h.location_captured_at>now()-interval '2 minutes'
    AND h.latitude BETWEEN $3 AND $4 AND h.longitude BETWEEN $5 AND $6
    AND NOT EXISTS(SELECT 1 FROM help_offers o WHERE o.booking_id=$2 AND o.helper_id=h.user_id)
    AND NOT EXISTS(SELECT 1 FROM help_bookings b WHERE b.helper_id=h.user_id AND b.status='accepted')
    AND NOT EXISTS(SELECT 1 FROM emergency_events e WHERE e.helper_id=h.user_id AND e.status='accepted')
    AND NOT EXISTS(SELECT 1 FROM help_offers o WHERE o.helper_id=h.user_id AND o.status='pending' AND o.expires_at>now())`,
    [booking.user_id,booking.id,...searchBounds(target)]);
  const nearest = (await rankHelpers<{user_id:string;latitude:number;longitude:number}>(candidates.rows,target))[0];
  if (!nearest) {
    await c.query("UPDATE help_bookings SET status='unmatched' WHERE id=$1", [booking.id]);
    await credit(c,booking.user_id,8900,'refund',`refund:${booking.id}`);
    await c.query("DELETE FROM live_locations WHERE kind='booking' AND session_id=$1",[booking.id]);
    return;
  }
  await c.query("INSERT INTO help_offers(booking_id,helper_id,expires_at,distance_meters,eta_minutes) VALUES($1,$2,now()+interval '45 seconds',$3,$4)",[booking.id,nearest.user_id,Math.round(nearest.distance),nearest.route.etaMinutes]);
  await c.query('INSERT INTO help_inbox(user_id,message) VALUES($1,$2)',[nearest.user_id,'A nearby person has requested community help. Open Kavach to review the offer.']);
}
async function expire(c: PoolClient) {
  const expired = await c.query("UPDATE help_offers SET status='expired' WHERE status='pending' AND expires_at<=now() RETURNING booking_id");
  for (const row of expired.rows) {
    const b=await c.query("SELECT * FROM help_bookings WHERE id=$1 AND status='searching' FOR UPDATE",[row.booking_id]);
    if (b.rows[0]) await dispatch(c,b.rows[0]);
  }
}
export async function registerHelpRoutes(app: Express, authenticate: RequestHandler, admin: RequestHandler) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallets(user_id varchar PRIMARY KEY REFERENCES users(id),balance integer NOT NULL DEFAULT 0 CHECK(balance>=0));
    CREATE TABLE IF NOT EXISTS wallet_entries(id bigserial PRIMARY KEY,user_id varchar REFERENCES users(id),amount integer NOT NULL,kind text NOT NULL,reference text NOT NULL UNIQUE,created_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS helpers(user_id varchar PRIMARY KEY REFERENCES users(id),email text NOT NULL,approved boolean DEFAULT false,available boolean DEFAULT false,latitude double precision,longitude double precision,updated_at timestamptz DEFAULT now(),reject_day date,reject_count integer DEFAULT 0,blocked_until timestamptz);
    CREATE TABLE IF NOT EXISTS help_bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id varchar REFERENCES users(id),helper_id varchar REFERENCES users(id),latitude double precision NOT NULL,longitude double precision NOT NULL,note text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'searching',created_at timestamptz DEFAULT now(),completed_at timestamptz);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_booking ON help_bookings(user_id) WHERE status IN ('searching','accepted');
    ALTER TABLE help_bookings ADD COLUMN IF NOT EXISTS notification_status jsonb;
    ALTER TABLE help_bookings ADD COLUMN IF NOT EXISTS initial_source text NOT NULL DEFAULT 'manual';
    ALTER TABLE help_bookings ADD COLUMN IF NOT EXISTS location_accuracy double precision;
    ALTER TABLE help_bookings ADD COLUMN IF NOT EXISTS location_captured_at timestamptz;
    CREATE TABLE IF NOT EXISTS helper_review_log(id bigserial PRIMARY KEY,helper_id varchar NOT NULL,action text NOT NULL,reviewer_id varchar NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS help_delivery_jobs(booking_id uuid PRIMARY KEY REFERENCES help_bookings(id),status text NOT NULL DEFAULT 'pending');
    CREATE TABLE IF NOT EXISTS help_offers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid REFERENCES help_bookings(id),helper_id varchar REFERENCES users(id),status text DEFAULT 'pending',expires_at timestamptz NOT NULL,UNIQUE(booking_id,helper_id));
    ALTER TABLE help_offers ADD COLUMN IF NOT EXISTS distance_meters integer;
    ALTER TABLE help_offers ADD COLUMN IF NOT EXISTS eta_minutes integer;
    CREATE TABLE IF NOT EXISTS help_inbox(id bigserial PRIMARY KEY,user_id varchar REFERENCES users(id),message text NOT NULL,created_at timestamptz DEFAULT now());
    ALTER TABLE help_inbox ADD COLUMN IF NOT EXISTS email_status text NOT NULL DEFAULT 'pending';
    CREATE INDEX IF NOT EXISTS help_offer_status ON help_offers(status,expires_at);
  `);
  await pool.query("ALTER TABLE help_delivery_jobs ADD COLUMN IF NOT EXISTS claimed_at timestamptz; ALTER TABLE help_delivery_jobs ADD COLUMN IF NOT EXISTS checked_at timestamptz; ALTER TABLE helpers ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false");
  let working = false;
  async function processJobs() {
    if (working) return true;
    working = true;
    try {
      await transaction(async c => { await c.query('SELECT pg_advisory_xact_lock(7142026)'); await expire(c); });
      await pool.query("UPDATE help_delivery_jobs SET status='unknown' WHERE status='sending' AND (claimed_at IS NULL OR claimed_at<now()-interval '1 minute')");
      const jobs = await pool.query("UPDATE help_delivery_jobs SET claimed_at=now(),status='sending' WHERE booking_id IN (SELECT booking_id FROM help_delivery_jobs WHERE status='pending' LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING booking_id");
      for (const job of jobs.rows) {
        const row = (await pool.query("SELECT b.*,u.phone AS helper_phone,r.full_name AS requester_name FROM help_bookings b JOIN users u ON u.id=b.helper_id JOIN users r ON r.id=b.user_id WHERE b.id=$1 AND b.status='accepted'",[job.booking_id])).rows[0];
        if (!row) {await pool.query("UPDATE help_delivery_jobs SET status='cancelled' WHERE booking_id=$1",[job.booking_id]);continue;}
        const message = 'Kavach: You accepted a community help request. Open the app to view the meeting point.';
        const s:Scope={kind:'booking',id:row.id,recipient:row.helper_id,purpose:'booking'};
        const [sms,call]=await Promise.all([notify('sms',row.helper_phone||'',message,'booking',s,'booking-'+row.id),notify('call',row.helper_phone||'',message,'booking',s,'booking-'+row.id)]);
        for(const status of [sms,call])await queueEmailFallback(s,status);

        await pool.query('UPDATE help_bookings SET notification_status=$2 WHERE id=$1',[row.id,JSON.stringify({sms,call})]);
        await pool.query("UPDATE help_delivery_jobs SET status='processed',checked_at=now() WHERE booking_id=$1",[row.id]);
      }
      await pool.query("UPDATE help_bookings b SET notification_status=jsonb_build_object('sms',jsonb_build_object('status','unknown','detail','Interrupted SMS attempt; not resent.'),'call',jsonb_build_object('status','unknown','detail','Interrupted call attempt; being reconciled.','provider','plivo','reference',a.ref::text,'sid',a.request_id)) FROM help_delivery_jobs j JOIN plivo_attempts a ON a.kind='booking' AND a.scope_id=j.booking_id WHERE b.id=j.booking_id AND j.status='unknown' AND b.notification_status IS NULL");
      await pool.query("UPDATE help_bookings b SET notification_status=jsonb_build_object('sms',jsonb_build_object('status','unknown','detail','Interrupted SMS attempt; not resent.'),'call',jsonb_build_object('status','unknown','detail','Interrupted call attempt; being reconciled.','provider','twilio','reference',a.ref::text,'sid',a.call_sid)) FROM help_delivery_jobs j JOIN twilio_attempts a ON a.kind='booking' AND a.scope_id=j.booking_id WHERE b.id=j.booking_id AND j.status='unknown' AND b.notification_status IS NULL");
      await pool.query("UPDATE help_delivery_jobs j SET status='processed',checked_at=NULL FROM help_bookings b WHERE j.booking_id=b.id AND j.status='unknown' AND b.notification_status->'call'->>'provider' IN ('plivo','twilio')");
      const receipts=await pool.query(`WITH picked AS (SELECT j.booking_id FROM help_delivery_jobs j JOIN help_bookings b ON b.id=j.booking_id WHERE j.status='processed' AND j.claimed_at>now()-interval '24 hours' AND (j.checked_at IS NULL OR j.checked_at<now()-interval '20 seconds') AND (b.notification_status->'sms'->>'status'='queued' OR b.notification_status->'call'->>'status' IN ('queued','unknown','completed')) LIMIT 5 FOR UPDATE OF j SKIP LOCKED) UPDATE help_delivery_jobs j SET checked_at=now() FROM picked p WHERE j.booking_id=p.booking_id RETURNING j.booking_id`);
      for(const job of receipts.rows){const row=(await pool.query('SELECT notification_status,helper_id FROM help_bookings WHERE id=$1',[job.booking_id])).rows[0];if(!row?.notification_status)continue;const state=row.notification_status,s:Scope={kind:'booking',id:job.booking_id,recipient:row.helper_id,purpose:'booking'};for(const name of ['sms','call'] as const){if(state[name]&&['queued','unknown','completed'].includes(state[name].status)){const r=await reconcile(name,state[name]);if(r){state[name]={...state[name],...r};await queueEmailFallback(s,r);}}}await pool.query('UPDATE help_bookings SET notification_status=$2 WHERE id=$1',[job.booking_id,JSON.stringify(state)]);}
      const fallback=(await pool.query("SELECT b.id,b.helper_id FROM help_bookings b WHERE b.status='accepted' AND b.created_at>now()-interval '30 minutes' AND (b.notification_status->'sms'->>'status' IN ('failed','unavailable') OR b.notification_status->'call'->>'status' IN ('failed','unavailable')) AND NOT EXISTS(SELECT 1 FROM email_fallback_jobs j WHERE j.kind='booking' AND j.scope_id=b.id AND j.recipient_id=b.helper_id) LIMIT 10")).rows;
      for(const b of fallback)await queueEmailFallback({kind:'booking',id:b.id,recipient:b.helper_id,purpose:'booking'},{status:'failed',detail:'Definite failed channel'});
      await drainEmailFallback();
      return true;
    } catch { console.error('Help worker unavailable');return false; }
    finally { working = false; }
  }
  app.get('/api/internal/booking-dispatch',async(req,res)=>{if(!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET){res.sendStatus(401);return;}try{const ok=await processJobs();res.set('Cache-Control','no-store').status(ok?200:503).json({ok});}catch{res.sendStatus(503);}});
  if (!process.env.VERCEL) setInterval(processJobs, 5000).unref();
  const route = (fn: (req: any,c: PoolClient)=>Promise<any>): RequestHandler => async(req,res)=>{
    try { const result=await transaction(async c=>{ await c.query("SELECT pg_advisory_xact_lock(7142026)"); await expire(c); if ((req as any).user.id!=='admin') await c.query('INSERT INTO wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING',[(req as any).user.id]); return fn(req,c); }); if (process.env.VERCEL) waitUntil(processJobs()); res.json(result); }
    catch(error:any) { res.status(error instanceof z.ZodError?400:error.status||500).json({message:error instanceof z.ZodError?'Please check your form values':error.status?error.message:'Unable to complete this action'}); }
  };
  app.get('/api/help',authenticate,route(async(req,c)=>{
    const id=req.user.id;
    const [wallet,entries,helper,bookings,offers,inbox]=[
      await c.query('SELECT balance FROM wallets WHERE user_id=$1',[id]),
      await c.query('SELECT * FROM wallet_entries WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[id]),
      await c.query('SELECT * FROM helpers WHERE user_id=$1',[id]),
      await c.query(`SELECT b.*,u.full_name AS helper_name,(b.status='accepted' AND (NOT coalesce(hh.available,false) OR GREATEST(hh.presence_at,hh.location_captured_at,b.created_at)<now()-interval '90 seconds')) AS helper_quiet,o.distance_meters AS offered_distance_meters,o.eta_minutes AS offered_eta_minutes,(SELECT j.status FROM email_fallback_jobs j WHERE j.kind='booking' AND j.scope_id=b.id AND j.recipient_id=b.helper_id) AS email_fallback_status
        FROM help_bookings b LEFT JOIN users u ON u.id=b.helper_id LEFT JOIN helpers hh ON hh.user_id=b.helper_id
        LEFT JOIN help_offers o ON o.booking_id=b.id AND o.status IN ('pending','accepted')
        WHERE b.user_id=$1 OR b.helper_id=$1 ORDER BY b.created_at DESC LIMIT 20`,[id]),
      await c.query(`SELECT o.id,o.expires_at,o.distance_meters,o.eta_minutes,b.note FROM help_offers o JOIN help_bookings b ON b.id=o.booking_id WHERE o.helper_id=$1 AND o.status='pending' AND b.status='searching'`,[id]),
      await c.query('SELECT * FROM help_inbox WHERE user_id=$1 ORDER BY id DESC LIMIT 10',[id]),
    ];
    return {balance:wallet.rows[0]?.balance||0,entries:entries.rows,helper:helper.rows[0]||null,bookings:bookings.rows.map(b=>{if(b.notification_status){const n=b.notification_status;b={...b,notification_status:Object.fromEntries(Object.entries(n).map(([k,v]:[string,any])=>[k,{status:v.status,detail:v.detail}]))};}if(!['searching','accepted'].includes(b.status)){const {latitude,longitude,note,location_accuracy,location_captured_at,...summary}=b;return summary;}return b;}),offers:offers.rows,inbox:inbox.rows,demo:process.env.LOCAL_DEMO==='true'&&process.env.NODE_ENV!=='production'};
  }));
  app.post('/api/help/demo-credit',authenticate,route(async(req,c)=>{
    if(process.env.LOCAL_DEMO!=='true'||process.env.NODE_ENV==='production') fail('Live payments are not configured',503);
    await credit(c,req.user.id,26700,'demo credit',`demo:${req.user.id}`); return {message:'Demo credit added once. This is not real money.'};
  }));
  app.post('/api/help/apply',authenticate,route(async(req,c)=>{
    const {email}=z.object({email:z.string().email().max(254)}).parse(req.body);
    const current=(await c.query('SELECT email FROM helpers WHERE user_id=$1',[req.user.id])).rows[0];
    if(current&&current.email!==email&&(await c.query("SELECT 1 FROM emergency_events WHERE helper_id=$1 AND status='accepted' UNION ALL SELECT 1 FROM help_bookings WHERE helper_id=$1 AND status='accepted'",[req.user.id])).rowCount)fail('Finish or safely hand over the active assignment before changing your helper email.',409);
    if(current?.email===email)return {message:'Application unchanged'};
    if(current){await c.query("UPDATE helpers SET email=$2,email_verified=false,approved=false,available=false,location_consent=false,latitude=NULL,longitude=NULL,location_accuracy=NULL,location_captured_at=clock_timestamp(),availability_epoch=availability_epoch+1 WHERE user_id=$1",[req.user.id,email]);await c.query("UPDATE emergency_offers SET status='offline' WHERE helper_id=$1 AND status='pending'",[req.user.id]);await c.query("UPDATE help_offers SET expires_at=now() WHERE helper_id=$1 AND status='pending'",[req.user.id]);await expire(c);}
    else await c.query('INSERT INTO helpers(user_id,email) VALUES($1,$2)',[req.user.id,email]);
    return {message:'Application sent for admin review. Email is not verified.'};

  }));
  app.post('/api/help/book',authenticate,route(async(req,c)=>{
    const data=location.extend({note:z.string().max(500).default(''),point:gpsPoint.optional(),livePoint:gpsPoint.optional()}).parse(req.body);
    const initial=data.point || (data.livePoint?.latitude===data.latitude && data.livePoint?.longitude===data.longitude ? data.livePoint:undefined);
    if(initial && (initial.latitude!==data.latitude || initial.longitude!==data.longitude)) fail('GPS fix must match the request location');
    if((await c.query("SELECT id FROM help_bookings WHERE user_id=$1 AND status IN ('searching','accepted')",[req.user.id])).rowCount) fail('You already have an active booking',409);
    const booking=(await c.query('INSERT INTO help_bookings(user_id,latitude,longitude,note,initial_source,location_accuracy,location_captured_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[req.user.id,data.latitude,data.longitude,data.note,initial?'gps':'manual',initial?.accuracy??null,initial?.capturedAt??null])).rows[0];
    if(data.livePoint){const p=data.livePoint;await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('booking',$1,$2,true,$3,$4,$5,$6,now())",[booking.id,req.user.id,p.latitude,p.longitude,p.accuracy,p.capturedAt]);}
    await credit(c,req.user.id,-8900,'booking',`booking:${booking.id}`); await dispatch(c,booking); return {message:'Booking processed. Check the status below.'};
  }));
  app.post('/api/help/offers/:id/:action',authenticate,route(async(req,c)=>{
    const action=z.enum(['accept','reject']).parse(req.params.action);
    const {shareConsent}=z.object({shareConsent:z.boolean().default(false)}).parse(req.body);
    const offer=(await c.query("SELECT * FROM help_offers WHERE id=$1 AND helper_id=$2 AND status='pending' AND expires_at>now() FOR UPDATE",[z.string().uuid().parse(req.params.id),req.user.id])).rows[0];
    if(!offer) fail('Offer expired or already handled',409);
    const b=(await c.query("SELECT * FROM help_bookings WHERE id=$1 AND status='searching' FOR UPDATE",[offer.booking_id])).rows[0];
    if(!b) fail('Booking is no longer available',409);
    await c.query('UPDATE help_offers SET status=$2 WHERE id=$1',[offer.id,action==='accept'?'accepted':'rejected']);
    if(action==='accept') {
      if((await c.query("SELECT 1 FROM emergency_events WHERE helper_id=$1 AND status='accepted' UNION ALL SELECT 1 FROM help_bookings WHERE helper_id=$1 AND status='accepted'",[req.user.id])).rowCount) fail('You already have an assignment',409);
      const helper=(await c.query("SELECT * FROM helpers WHERE user_id=$1 AND approved AND available AND location_consent AND location_captured_at>now()-interval '2 minutes' AND (blocked_until IS NULL OR blocked_until<=now())",[req.user.id])).rows[0];
      if(!helper||helper.location_accuracy==null||helper.location_accuracy>250||distanceCheck(helper.latitude,helper.longitude,b.latitude,b.longitude)>5000)fail('Your availability or location expired',409);
      await c.query("UPDATE help_bookings SET status='accepted',helper_id=$2 WHERE id=$1",[b.id,req.user.id]);
      if(shareConsent) await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at) VALUES ('booking',$1,$2,true,$3,$4,$5,$6,now())",[b.id,req.user.id,helper.latitude,helper.longitude,helper.location_accuracy,helper.location_captured_at]);
      await c.query('INSERT INTO help_delivery_jobs(booking_id) VALUES($1) ON CONFLICT DO NOTHING',[b.id]);
    } else {
      const h=(await c.query(`UPDATE helpers SET reject_count=CASE WHEN reject_day=(now() AT TIME ZONE 'Asia/Kolkata')::date THEN reject_count+1 ELSE 1 END,reject_day=(now() AT TIME ZONE 'Asia/Kolkata')::date WHERE user_id=$1 RETURNING *`,[req.user.id])).rows[0];
      if(h.reject_count>=3) {
        await c.query("UPDATE helpers SET blocked_until=now()+interval '24 hours',available=false WHERE user_id=$1",[req.user.id]);
        await c.query('INSERT INTO help_inbox(user_id,message) VALUES($1,$2)',[req.user.id,'Your helper account is blocked for 24 hours after 3 rejected requests today. Availability will remain off until you enable it again.']);
      }
      await dispatch(c,b);
    }
    return {message:action==='accept'?'Request accepted. Go to the shared location.':'Request declined',bookingId:b.id};
  }));
  app.post('/api/help/bookings/:id/:action',authenticate,route(async(req,c)=>{
    const action=z.enum(['cancel','complete']).parse(req.params.action);
    const b=(await c.query('SELECT * FROM help_bookings WHERE id=$1 AND user_id=$2 FOR UPDATE',[z.string().uuid().parse(req.params.id),req.user.id])).rows[0];
    if(!b||!['searching','accepted'].includes(b.status)) fail('Booking is no longer active',409);
    if(action==='complete'&&b.status!=='accepted') fail('A helper must accept first');
    await c.query('UPDATE help_bookings SET status=$2,completed_at=now() WHERE id=$1',[b.id,action==='complete'?'completed':'cancelled']);
    await c.query("UPDATE help_offers SET status='cancelled' WHERE booking_id=$1 AND status='pending'",[b.id]);
    await c.query("DELETE FROM live_locations WHERE kind='booking' AND session_id=$1",[b.id]);
    if(action==='cancel') await credit(c,b.user_id,8900,'refund',`refund:${b.id}`);
    else {await c.query('INSERT INTO wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING',[b.helper_id]); await credit(c,b.helper_id,6000,'helper earning',`earning:${b.id}`);}
    return {message:action==='complete'?'Help completed. Helper earned ₹60; platform share is ₹29.':'Booking cancelled and ₹89 refunded'};
  }));
  app.post('/api/help/admin/:id/suspend',authenticate,admin,route(async(req,c)=>{
    const id=req.params.id;
    if((await c.query("SELECT 1 FROM help_bookings WHERE helper_id=$1 AND status='accepted' UNION ALL SELECT 1 FROM emergency_events WHERE helper_id=$1 AND status='accepted'",[id])).rowCount)fail('Active assignment: arrange a safe handover before suspension.',409);
    const r=await c.query("UPDATE helpers SET approved=false,available=false,location_consent=false,availability_epoch=availability_epoch+1,latitude=NULL,longitude=NULL,location_accuracy=NULL WHERE user_id=$1",[id]);if(!r.rowCount)fail('Helper application not found',404);
    await c.query("UPDATE emergency_offers SET status='offline' WHERE helper_id=$1 AND status='pending'",[id]);await c.query("UPDATE help_offers SET expires_at=now() WHERE helper_id=$1 AND status='pending'",[id]);await expire(c);
    await c.query('INSERT INTO helper_review_log(helper_id,action,reviewer_id) VALUES($1,$2,$3)',[id,'suspended',req.user.id]);return {message:'Helper approval revoked'};
  }));
  app.get('/api/help/admin',authenticate,admin,route(async(_req,c)=>({helpers:(await c.query('SELECT h.user_id,h.approved,h.email,h.email_verified,h.blocked_until,u.full_name,u.username FROM helpers h JOIN users u ON u.id=h.user_id ORDER BY h.updated_at DESC')).rows,bookings:(await c.query('SELECT id,status,created_at,completed_at FROM help_bookings ORDER BY created_at DESC LIMIT 100')).rows})));
  app.post('/api/help/admin/:id/approve',authenticate,admin,route(async(req,c)=>{const result=await c.query('UPDATE helpers SET approved=true WHERE user_id=$1',[req.params.id]);if(!result.rowCount)fail('Helper application not found',404);await c.query('INSERT INTO helper_review_log(helper_id,action,reviewer_id) VALUES($1,$2,$3)',[req.params.id,'approved',req.user.id]);return {message:'Helper approved'};}));
}
