import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { pool } from "./db";
import { routeEstimate } from "./routing";

export const gpsPoint = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracy: z.number().finite().min(0).max(100000),
  capturedAt: z.string().datetime().refine(value => {
    const age = Date.now() - Date.parse(value);
    return age >= -10000 && age < 120000;
  }, "Location must be recent"),
  source: z.literal("gps"),
});
export const manualPoint = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  source: z.literal("manual"),
});
const sessionKey = z.object({ kind: z.enum(["sos", "booking"]), id: z.string().uuid() });

export async function registerTrackingRoutes(app: Express, authenticate: RequestHandler) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS live_locations (
      kind text NOT NULL CHECK(kind IN ('sos','booking')),
      session_id uuid NOT NULL, user_id varchar NOT NULL REFERENCES users(id),
      sharing boolean NOT NULL DEFAULT false,
      latitude double precision, longitude double precision, accuracy double precision,
      captured_at timestamptz, received_at timestamptz,
      PRIMARY KEY(kind,session_id,user_id)
    );
    ALTER TABLE live_locations ADD COLUMN IF NOT EXISTS consent_epoch integer NOT NULL DEFAULT 0;
    ALTER TABLE live_locations ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
    ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS initial_source text NOT NULL DEFAULT 'gps';
  `);
  app.get("/api/tracking", authenticate, async (req: any, res) => {
    try {
      const id = req.user.id;
      const result = await pool.query(`
        WITH sessions AS (
          SELECT 'sos' AS kind,id,user_id,helper_id,status,latitude,longitude,initial_source AS source
          FROM emergency_events WHERE status IN ('searching','accepted') AND (user_id=$1 OR helper_id=$1)
          UNION ALL
          SELECT 'booking',id,user_id,helper_id,status,latitude,longitude,initial_source
          FROM help_bookings WHERE status IN ('searching','accepted') AND (user_id=$1 OR helper_id=$1)
        )
        SELECT s.*,self.consent_epoch AS self_epoch,self.sharing AS self_sharing,self.latitude AS self_lat,self.longitude AS self_lng,
          self.accuracy AS self_accuracy,self.captured_at AS self_time,
          peer.latitude AS peer_lat,peer.longitude AS peer_lng,peer.accuracy AS peer_accuracy,peer.captured_at AS peer_time
        FROM sessions s
        LEFT JOIN live_locations self ON self.kind=s.kind AND self.session_id=s.id AND self.user_id=$1
        LEFT JOIN live_locations peer ON s.status='accepted' AND peer.kind=s.kind AND peer.session_id=s.id
          AND peer.user_id=CASE WHEN s.user_id=$1 THEN s.helper_id ELSE s.user_id END
          AND peer.sharing AND peer.received_at>now()-interval '90 seconds' AND peer.captured_at>now()-interval '120 seconds'
      `, [id]);
      res.set("Cache-Control", "no-store").json(await Promise.all(result.rows.map(async row => ({
        kind: row.kind, id: row.id, role: row.user_id === id ? "requester" : "helper", status: row.status,
        initial: { latitude: row.latitude, longitude: row.longitude, source: row.source },
        sharing: !!row.self_sharing,consentEpoch:row.self_epoch??0,
        self: row.self_sharing && row.self_time && Date.now() - new Date(row.self_time).getTime() < 120000
          ? { latitude: row.self_lat, longitude: row.self_lng, accuracy: row.self_accuracy, capturedAt: row.self_time } : null,
        peer: row.peer_time ? { latitude: row.peer_lat, longitude: row.peer_lng, accuracy: row.peer_accuracy, capturedAt: row.peer_time } : null,
        route: await liveRoute(row,id),
      }))));
    } catch (error) {
      console.error("Tracking read failed", error instanceof Error ? error.message : "");
      res.status(500).json({ message: "Unable to load live locations." });
    }
  });

  app.post("/api/tracking/:kind/:id", authenticate, async (req: any, res) => {
    const key = sessionKey.safeParse(req.params);
    const body = z.discriminatedUnion("action", [
      z.object({ action: z.literal("start"),epoch:z.number().int().min(0).optional(), point: gpsPoint }),
      z.object({ action: z.literal("update"), point: gpsPoint }),
      z.object({ action: z.literal("stop") }),
    ]).safeParse(req.body);
    if (!key.success || !body.success) { res.status(400).json({ message: "A valid session and recent GPS fix are required." }); return; }
    const { kind, id } = key.data;
    const user = req.user.id;
    const table = kind === "sos" ? "emergency_events" : "help_bookings";
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const session = (await c.query(
        `SELECT * FROM ${table} WHERE id=$1 AND status IN ('searching','accepted')
         AND (user_id=$2 OR (helper_id=$2 AND status='accepted')) FOR UPDATE`, [id, user],
      )).rows[0];
      if (!session) {
        await c.query("ROLLBACK"); res.status(404).json({ message: "Active session not found." }); return;
      }
      const data = body.data;
      if (data.action === "stop") {
        if(kind==='sos'&&session.user_id===user) await c.query("UPDATE emergency_events SET guardian_live_consent=false WHERE id=$1",[id]);
        await c.query("INSERT INTO live_locations(kind,session_id,user_id,sharing,stopped_at,consent_epoch) VALUES($1,$2,$3,false,clock_timestamp(),1) ON CONFLICT(kind,session_id,user_id) DO UPDATE SET consent_epoch=live_locations.consent_epoch+CASE WHEN live_locations.sharing THEN 1 ELSE 0 END,sharing=false,latitude=NULL,longitude=NULL,accuracy=NULL,captured_at=NULL,received_at=NULL,stopped_at=clock_timestamp()",[kind,id,user]);
      } else {
        const p = data.point;
        if (data.action === "start") {
          const saved=await c.query(`INSERT INTO live_locations(kind,session_id,user_id,sharing,latitude,longitude,accuracy,captured_at,received_at)
            VALUES($1,$2,$3,true,$4,$5,$6,$7,now())
            ON CONFLICT(kind,session_id,user_id) DO UPDATE SET sharing=true,latitude=$4,longitude=$5,accuracy=$6,captured_at=$7,received_at=now() WHERE live_locations.consent_epoch=$8 AND (live_locations.captured_at IS NULL OR live_locations.captured_at<=$7) AND (live_locations.stopped_at IS NULL OR live_locations.stopped_at<$7::timestamptz)`,
            [kind,id,user,p.latitude,p.longitude,p.accuracy,p.capturedAt,data.epoch??0]);
          if(!saved.rowCount){await c.query('ROLLBACK');res.status(409).json({message:'A newer location is already active.'});return;}
        } else {
          const updated = await c.query(`UPDATE live_locations SET latitude=$4,longitude=$5,accuracy=$6,captured_at=$7,received_at=now()
            WHERE kind=$1 AND session_id=$2 AND user_id=$3 AND sharing=true AND (captured_at IS NULL OR captured_at<=$7)`,
            [kind,id,user,p.latitude,p.longitude,p.accuracy,p.capturedAt]);
          if (!updated.rowCount) {
            await c.query("ROLLBACK"); res.status(409).json({ message: "Live sharing is off or the position is older than the latest fix." }); return;
          }
        }
        // The initial request point stays separate from the revocable live location.
      }
      await c.query("COMMIT"); res.json({ message: data.action === "stop" ? "Live sharing stopped" : "Live location updated" });
    } catch (error) {
      await c.query("ROLLBACK");
      console.error("Tracking update failed", error instanceof Error ? error.message : "");
      res.status(500).json({ message: "Unable to update live location." });
    } finally { c.release(); }
  });
}

async function liveRoute(row: any, userId: string) {
  const self = row.self_sharing && row.self_time && Date.now() - new Date(row.self_time).getTime() < 120000
    ? {latitude:row.self_lat,longitude:row.self_lng} : null;
  const peer = row.peer_time ? {latitude:row.peer_lat,longitude:row.peer_lng} : null;
  const initial = {latitude:row.latitude,longitude:row.longitude};
  const requester = row.user_id === userId;
  const helperPosition = requester ? peer : self;
  const requesterPosition = (requester ? self : peer) || initial;
  if (row.status === 'accepted' && helperPosition) {
    return {...await routeEstimate(helperPosition,requesterPosition), destination: (requester ? self : peer) ? 'live' : 'initial'};
  }
}
