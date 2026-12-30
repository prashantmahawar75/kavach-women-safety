import { pool } from './db';
import { notify,reconcile } from './notifications';
import {queueEmailFallback,drainEmailFallback} from './email-fallback';
import {scopeActive,type Scope} from './notification-scope';
import {publicOrigin} from './providers';

// A leased row has not yet been submitted; a processing row MIGHT already
// have reached the carrier. Recover the former, never blindly repeat the latter.
export async function drainEmergencyJobs(){
 await pool.query("UPDATE emergency_messages m SET status=CASE WHEN e.status='closed' THEN 'cancelled' ELSE 'pending' END,phone=CASE WHEN e.status='closed' THEN NULL ELSE m.phone END,message=CASE WHEN e.status='closed' THEN '' ELSE m.message END,lease_until=NULL FROM emergency_events e WHERE e.id=m.event_id AND m.status='leased' AND m.lease_until<now()");
 await pool.query("UPDATE emergency_messages SET status='unknown',detail='Worker interrupted; carrier outcome unknown. Not resent.',phone=NULL,message='',lease_until=NULL WHERE status='processing' AND (lease_until IS NULL OR lease_until<now())");
 await pool.query("UPDATE emergency_messages SET phone=NULL,message='' WHERE status NOT IN ('pending','leased','processing') AND (phone IS NOT NULL OR message<>'')");
 for(let batch=0;batch<3;batch++){
  const jobs=await pool.query(`WITH next AS (SELECT id FROM emergency_messages WHERE status='pending' ORDER BY priority,id LIMIT 4 FOR UPDATE SKIP LOCKED)
    UPDATE emergency_messages m SET status='leased',lease_until=clock_timestamp()+interval '60 seconds' FROM next WHERE m.id=next.id RETURNING m.id,m.priority`);
  if(!jobs.rowCount)break;
  await Promise.all(jobs.rows.sort((a,b)=>a.priority-b.priority||Number(a.id)-Number(b.id)).map(async job=>{
    const active=await pool.query(`UPDATE emergency_messages m SET status='processing',lease_until=clock_timestamp()+interval '40 seconds'
     FROM emergency_events e WHERE m.id=$1 AND m.event_id=e.id AND m.status='leased' AND m.lease_until>clock_timestamp() AND e.status IN ('searching','accepted') AND
       ((m.purpose='guardian' AND e.contact_consent) OR (m.purpose='assignment' AND e.status='accepted' AND e.helper_id=m.recipient_id) OR
       (m.purpose='offer' AND e.status='searching' AND EXISTS(SELECT 1 FROM emergency_offers o JOIN helpers h ON h.user_id=o.helper_id WHERE o.event_id=e.id AND o.helper_id=m.recipient_id AND o.status='pending' AND h.approved AND h.available AND h.location_consent AND h.location_accuracy<=250 AND h.location_captured_at>now()-interval '2 minutes' AND (h.blocked_until IS NULL OR h.blocked_until<=now())
         AND power(sin(radians(h.latitude-e.latitude)/2),2)+cos(radians(h.latitude))*cos(radians(e.latitude))*power(sin(radians(h.longitude-e.longitude)/2),2)<=power(sin(5000.0/(2*6371000)),2))))
     RETURNING m.*`,[job.id]);
    if(!active.rowCount){await pool.query("UPDATE emergency_messages SET status='cancelled',detail='Offer or event no longer active.',phone=NULL,message='' WHERE id=$1 AND status='leased'",[job.id]);return;}
    const m=active.rows[0],s:Scope={kind:'sos',id:m.event_id,recipient:m.recipient_id,purpose:m.purpose};
    if(!await scopeActive(s)){await pool.query("UPDATE emergency_messages SET status='cancelled',phone=NULL,message='',lease_until=NULL WHERE id=$1 AND status='processing'",[m.id]);return;}
    const prefix=publicOrigin()+'/api/contact-location/',token=m.purpose==='guardian'&&m.message.includes(prefix)?m.message.split(prefix)[1]:'';
    const r=await notify(m.channel,m.phone||'',m.message,m.purpose,s,'sos-'+m.id,token);
    await pool.query("UPDATE emergency_messages SET status=$2,detail=$3,provider_sid=$4,checked_at=now(),lease_until=NULL,phone=NULL,message='',provider_name=$5,provider_reference=$6,recipient_digest=$7 WHERE id=$1 AND status IN ('processing','unknown')",[m.id,r.status,r.detail||null,r.sid||null,r.provider||null,r.reference||null,r.recipientDigest||null]);
    await queueEmailFallback(s,r);

  }));
 }
 // If the worker died after creating a voice attempt but before saving the result, recover by immutable scope.
 await pool.query("UPDATE emergency_messages m SET provider_name='plivo',provider_reference=a.ref::text,provider_sid=COALESCE(m.provider_sid,a.request_id) FROM plivo_attempts a WHERE a.kind='sos' AND a.scope_id=m.event_id AND a.recipient_id=m.recipient_id AND a.purpose=m.purpose AND m.channel='call' AND m.status='unknown' AND m.provider_reference IS NULL");
 // Signed terminal callbacks can finish an interrupted processing row without a second send.
 await pool.query("UPDATE emergency_messages m SET status=CASE WHEN a.acknowledged_at IS NOT NULL THEN 'acknowledged' ELSE a.status END,detail=CASE WHEN a.acknowledged_at IS NOT NULL THEN 'Recipient pressed 1; arrival not confirmed.' WHEN a.status='failed' THEN 'Provider reported an unsuccessful call.' ELSE 'Call completed; human acknowledgement not confirmed.' END,provider_name='plivo',provider_reference=a.ref::text,provider_sid=COALESCE(m.provider_sid,a.request_id),lease_until=NULL,phone=NULL,message='' FROM plivo_attempts a WHERE a.kind='sos' AND a.scope_id=m.event_id AND a.recipient_id=m.recipient_id AND a.purpose=m.purpose AND m.channel='call' AND (a.acknowledged_at IS NOT NULL OR a.status IN ('failed','completed')) AND m.status IN ('processing','queued','unknown','completed','failed') AND m.status<>'acknowledged'");
 await pool.query("UPDATE emergency_messages m SET provider_name='twilio',provider_reference=a.ref::text,provider_sid=COALESCE(m.provider_sid,a.call_sid) FROM twilio_attempts a WHERE a.kind='sos' AND a.scope_id=m.event_id AND a.recipient_id=m.recipient_id AND a.purpose=m.purpose AND m.channel='call' AND m.status='unknown' AND m.provider_reference IS NULL");
 await pool.query("UPDATE emergency_messages m SET status=CASE WHEN a.acknowledged_at IS NOT NULL THEN 'acknowledged' ELSE a.status END,detail=CASE WHEN a.acknowledged_at IS NOT NULL THEN 'Recipient pressed 1; arrival not confirmed.' WHEN a.status='failed' THEN 'Provider reported an unsuccessful call.' ELSE 'Call completed; human acknowledgement not confirmed.' END,provider_name='twilio',provider_reference=a.ref::text,provider_sid=COALESCE(m.provider_sid,a.call_sid),lease_until=NULL,phone=NULL,message='' FROM twilio_attempts a WHERE a.kind='sos' AND a.scope_id=m.event_id AND a.recipient_id=m.recipient_id AND a.purpose=m.purpose AND m.channel='call' AND (a.acknowledged_at IS NOT NULL OR a.status IN ('failed','completed')) AND m.status IN ('processing','queued','unknown','completed','failed') AND m.status<>'acknowledged'");
 const receipt=await pool.query(`WITH next AS (SELECT id FROM emergency_messages WHERE (status='queued' OR status='unknown' AND provider_name IN ('plivo','twilio') AND provider_reference IS NOT NULL OR status='completed' AND provider_name IN ('plivo','twilio')) AND provider_name IN ('plivo','twilio','fast2sms') AND created_at>now()-interval '24 hours' AND (checked_at IS NULL OR checked_at<now()-interval '20 seconds') ORDER BY checked_at NULLS FIRST LIMIT 12 FOR UPDATE SKIP LOCKED) UPDATE emergency_messages m SET checked_at=now() FROM next WHERE m.id=next.id RETURNING m.*`);
 await Promise.all(receipt.rows.map(async m=>{const r=await reconcile(m.channel,{provider:m.provider_name,sid:m.provider_sid,reference:m.provider_reference,recipientDigest:m.recipient_digest});if(r){await pool.query("UPDATE emergency_messages SET status=$2,detail=$3 WHERE id=$1 AND status IN ('queued','unknown','completed')",[m.id,r.status,r.detail]);await queueEmailFallback({kind:'sos',id:m.event_id,recipient:m.recipient_id,purpose:m.purpose},r);}}));
 await pool.query("UPDATE emergency_messages SET status='unknown',detail='No final carrier receipt within 24 hours.' WHERE status='queued' AND created_at<now()-interval '24 hours'");
 // Provider results are reconciled from durable state even if the sending worker died before enqueueing fallback.
 const failures=(await pool.query("SELECT DISTINCT m.event_id,m.recipient_id,m.purpose FROM emergency_messages m JOIN emergency_events e ON e.id=m.event_id WHERE m.status IN ('failed','unavailable') AND m.purpose IN ('guardian','offer','assignment') AND e.status IN ('searching','accepted') AND m.created_at>now()-interval '30 minutes' AND NOT EXISTS(SELECT 1 FROM email_fallback_jobs j WHERE j.kind='sos' AND j.scope_id=m.event_id AND j.recipient_id=m.recipient_id AND j.purpose=m.purpose) LIMIT 25")).rows;
 for(const m of failures)await queueEmailFallback({kind:'sos',id:m.event_id,recipient:m.recipient_id,purpose:m.purpose},{status:'failed',detail:'Definite failed channel'});
 await drainEmailFallback();
}
