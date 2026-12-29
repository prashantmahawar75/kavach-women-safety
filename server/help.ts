import { waitUntil } from '@vercel/functions';
import { notify as exotelSend } from './notifications';
import { sendHelperEmail } from './alerts';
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
  const candidates = await c.query(`SELECT h.* FROM helpers h WHERE h.approved AND h.available AND h.location_consent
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
    CREATE TABLE IF NOT EXISTS help_delivery_jobs(booking_id uuid PRIMARY KEY REFERENCES help_bookings(id),status text NOT NULL DEFAULT 'pending');
    CREATE TABLE IF NOT EXISTS help_offers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid REFERENCES help_bookings(id),helper_id varchar REFERENCES users(id),status text DEFAULT 'pending',expires_at timestamptz NOT NULL,UNIQUE(booking_id,helper_id));
    ALTER TABLE help_offers ADD COLUMN IF NOT EXISTS distance_meters integer;
    ALTER TABLE help_offers ADD COLUMN IF NOT EXISTS eta_minutes integer;
    CREATE TABLE IF NOT EXISTS help_inbox(id bigserial PRIMARY KEY,user_id varchar REFERENCES users(id),message text NOT NULL,created_at timestamptz DEFAULT now());
    ALTER TABLE help_inbox ADD COLUMN IF NOT EXISTS email_status text NOT NULL DEFAULT 'pending';
    CREATE INDEX IF NOT EXISTS help_offer_status ON help_offers(status,expires_at);
  `);
  let working = false;
  async function processJobs() {
    if (working) return;
    working = true;
    try {
      await transaction(async c => { await c.query('SELECT pg_advisory_xact_lock(7142026)'); await expire(c); });
      const jobs = await pool.query("UPDATE help_delivery_jobs SET status='sending' WHERE booking_id IN (SELECT booking_id FROM help_delivery_jobs WHERE status='pending' LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING booking_id");
      for (const job of jobs.rows) {
        const row = (await pool.query("SELECT b.*,u.phone AS helper_phone,r.full_name AS requester_name FROM help_bookings b JOIN users u ON u.id=b.helper_id JOIN users r ON r.id=b.user_id WHERE b.id=$1 AND b.status='accepted'",[job.booking_id])).rows[0];
        if (!row) {await pool.query("UPDATE help_delivery_jobs SET status='cancelled' WHERE booking_id=$1",[job.booking_id]);continue;}
        const message = `Kavach: You accepted a help request for ${row.requester_name||'a community member'}. Meeting location: https://maps.google.com/?q=${row.latitude},${row.longitude}. Please check the app for details.`;
        const [sms,call] = await Promise.all([exotelSend('sms',row.helper_phone||'',message),exotelSend('call',row.helper_phone||'',`Kavach. You accepted a help request. Please check your SMS and app for the exact meeting location. The requester is waiting for you.`)]);
        await pool.query('UPDATE help_bookings SET notification_status=$2 WHERE id=$1',[row.id,JSON.stringify({sms,call})]);
        await pool.query("UPDATE help_delivery_jobs SET status='processed' WHERE booking_id=$1",[row.id]);
      }
      if (process.env.BREVO_API_KEY && process.env.ALERT_EMAIL_FROM) {
        const messages = await pool.query("WITH claimed AS (UPDATE help_inbox SET email_status='sending' WHERE id IN (SELECT id FROM help_inbox WHERE email_status='pending' LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING *) SELECT i.id,i.message,h.email FROM claimed i JOIN helpers h ON h.user_id=i.user_id");
        for (const m of messages.rows) {
          // Mark before sending: a timeout may have been accepted by the provider.
          try { const accepted = await sendHelperEmail(m.email,m.message); await pool.query('UPDATE help_inbox SET email_status=$2 WHERE id=$1',[m.id,accepted?'queued':'failed']); }
          catch { await pool.query("UPDATE help_inbox SET email_status='unknown' WHERE id=$1",[m.id]); }
        }
      }
    } catch (error) { console.error('Help worker failed', error instanceof Error ? error.message : 'Unknown error'); }
    finally { working = false; }
  }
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
      await c.query(`SELECT b.*,u.full_name AS helper_name,o.distance_meters AS offered_distance_meters,o.eta_minutes AS offered_eta_minutes
        FROM help_bookings b LEFT JOIN users u ON u.id=b.helper_id
        LEFT JOIN help_offers o ON o.booking_id=b.id AND o.status IN ('pending','accepted')
        WHERE b.user_id=$1 OR b.helper_id=$1 ORDER BY b.created_at DESC LIMIT 20`,[id]),
      await c.query(`SELECT o.id,o.expires_at,o.distance_meters,o.eta_minutes,b.note FROM help_offers o JOIN help_bookings b ON b.id=o.booking_id WHERE o.helper_id=$1 AND o.status='pending' AND b.status='searching'`,[id]),
      await c.query('SELECT * FROM help_inbox WHERE user_id=$1 ORDER BY id DESC LIMIT 10',[id]),
    ];
    return {balance:wallet.rows[0]?.balance||0,entries:entries.rows,helper:helper.rows[0]||null,bookings:bookings.rows,offers:offers.rows,inbox:inbox.rows,demo:process.env.LOCAL_DEMO==='true'&&process.env.NODE_ENV!=='production'};
  }));
  app.post('/api/help/demo-credit',authenticate,route(async(req,c)=>{
    if(process.env.LOCAL_DEMO!=='true'||process.env.NODE_ENV==='production') fail('Live payments are not configured',503);
    await credit(c,req.user.id,26700,'demo credit',`demo:${req.user.id}`); return {message:'Demo credit added once. This is not real money.'};
  }));
  app.post('/api/help/apply',authenticate,route(async(req,c)=>{
    const {email}=z.object({email:z.string().email().max(254)}).parse(req.body);
    await c.query('INSERT INTO helpers(user_id,email) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET email=$2',[req.user.id,email]); return {message:'Application sent for admin approval'};
  }));
  app.post('/api/help/book',authenticate,route(async(req,c)=>{
    const data=location.extend({note:z.string().max(500).default(''),point:gpsPoint.optional(),livePoint:gpsPoint.optional()}).parse(req.body);
    const initial=data.point || data.livePoint;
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
      if(!helper)fail('Your availability or location expired',409);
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
  app.get('/api/help/admin',authenticate,admin,route(async(_req,c)=>({helpers:(await c.query('SELECT h.*,u.full_name,u.username FROM helpers h JOIN users u ON u.id=h.user_id ORDER BY h.updated_at DESC')).rows,bookings:(await c.query('SELECT * FROM help_bookings ORDER BY created_at DESC LIMIT 100')).rows})));
  app.post('/api/help/admin/:id/approve',authenticate,admin,route(async(req,c)=>{await c.query('UPDATE helpers SET approved=true WHERE user_id=$1',[req.params.id]);return {message:'Helper approved'};}));
}
