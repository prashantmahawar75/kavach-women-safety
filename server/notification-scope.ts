import type {PoolClient} from 'pg';
import {pool} from './db';
import {digestPhone,type Purpose} from './providers';
export type Scope={kind:'sos'|'booking';id:string;recipient:string;purpose:Purpose};
type DB=Pick<PoolClient,'query'>|typeof pool;
// Check again just before each network submission, and before rendering any linked content.
export async function scopeActive(s:Scope,db:DB=pool){
 if(s.kind==='booking')return !!(await db.query("SELECT 1 FROM help_bookings WHERE id=$1 AND helper_id=$2 AND status='accepted'",[s.id,s.recipient])).rowCount;
 if(s.purpose==='guardian'){const row=(await db.query("SELECT e.guardian_contact_digest,u.emergency_contact FROM emergency_events e JOIN users u ON u.id=e.user_id WHERE e.id=$1 AND e.user_id=$2 AND e.status IN ('searching','accepted') AND e.contact_consent",[s.id,s.recipient])).rows[0];return !!row&&(process.env.NOTIFICATION_MODE!=='live'||!!row.guardian_contact_digest&&row.guardian_contact_digest===digestPhone(row.emergency_contact||''));}
 if(s.purpose==='assignment')return !!(await db.query("SELECT 1 FROM emergency_events WHERE id=$1 AND helper_id=$2 AND status='accepted'",[s.id,s.recipient])).rowCount;
 return !!(await db.query("SELECT 1 FROM emergency_offers o JOIN emergency_events e ON e.id=o.event_id JOIN helpers h ON h.user_id=o.helper_id WHERE e.id=$1 AND o.helper_id=$2 AND o.status='pending' AND e.status='searching' AND h.approved AND h.available AND h.location_consent AND h.location_accuracy<=250 AND h.location_captured_at>now()-interval '2 minutes' AND (h.blocked_until IS NULL OR h.blocked_until<=now()) AND power(sin(radians(h.latitude-e.latitude)/2),2)+cos(radians(h.latitude))*cos(radians(e.latitude))*power(sin(radians(h.longitude-e.longitude)/2),2)<=power(sin(5000.0/(2*6371000)),2)",[s.id,s.recipient])).rowCount;
}
export const scopeFromRow=(r:any):Scope=>({kind:r.kind,id:r.scope_id,recipient:r.recipient_id,purpose:r.purpose});
