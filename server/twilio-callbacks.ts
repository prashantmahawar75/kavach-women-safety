import {escapeTwiml,twilioAlertSay} from './twilio-alert-voice';
import type {Express} from 'express';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {pool} from './db';
import {digestPhone,type Delivery} from './providers';
import {approvedTwilioRecipient,attemptRef,callSid,twilioConfig,twilioReceipt,twilioSend,twilioStatus,validateTwilioSignature,type TwilioConfig} from './twilio-provider';
import {scopeActive,scopeFromRow,type Scope} from './notification-scope';
type DB=Pick<PoolClient,'query'>|typeof pool;
const result=(status:Delivery['status'],detail:string,ref?:string,sid?:string):Delivery=>({status,detail,provider:'twilio',reference:ref,sid});
async function eligible(db:DB,s:Scope,digest:string,c:TwilioConfig){
 if(!await scopeActive(s,db))return false;
 const row=(await db.query('SELECT phone,emergency_contact FROM users WHERE id=$1',[s.recipient])).rows[0],phone=s.purpose==='guardian'?row?.emergency_contact:row?.phone;
 return typeof phone==='string'&&digestPhone(phone)===digest&&approvedTwilioRecipient(c,phone);
}
export async function startTwilioVoice(scope:Scope,phone:string):Promise<Delivery>{
 const c=twilioConfig('production'),digest=digestPhone(phone);
 if(!c||!digest||!approvedTwilioRecipient(c,phone))return result('unavailable','Twilio production voice or verified recipient is unavailable.');
 if(!await eligible(pool,scope,digest,c))return result('unavailable','Voice recipient or request is no longer eligible.');
 const previous=(await pool.query("SELECT ref,request_id FROM plivo_attempts WHERE kind=$1 AND scope_id=$2 AND recipient_id=$3 AND purpose=$4",[scope.kind,scope.id,scope.recipient,scope.purpose])).rows[0];
 if(previous)return {status:'unknown',detail:'An existing Plivo attempt was retained; no second voice call.',provider:'plivo',reference:previous.ref,sid:previous.request_id||undefined};
 const ref=randomUUID(),inserted=await pool.query("INSERT INTO twilio_attempts(ref,kind,scope_id,recipient_id,purpose,to_digest,account_sid,from_number) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(kind,scope_id,recipient_id,purpose) DO NOTHING RETURNING ref",[ref,scope.kind,scope.id,scope.recipient,scope.purpose,digest,c.account,c.from]);
 if(!inserted.rowCount){const old=(await pool.query("SELECT ref,call_sid FROM twilio_attempts WHERE kind=$1 AND scope_id=$2 AND recipient_id=$3 AND purpose=$4",[scope.kind,scope.id,scope.recipient,scope.purpose])).rows[0];return result('unknown','Existing Twilio attempt retained; not resent.',old?.ref,old?.call_sid||undefined);}
 if(scope.kind==='sos')await pool.query("UPDATE emergency_messages SET provider_name='twilio',provider_reference=$4 WHERE event_id=$1 AND recipient_id=$2 AND purpose=$3 AND channel='call' AND status='processing'",[scope.id,scope.recipient,scope.purpose,ref]);
 else await pool.query("UPDATE help_bookings SET notification_status=jsonb_set(coalesce(notification_status,'{}'::jsonb),'{call}',jsonb_build_object('provider','twilio','reference',$2::text,'status','unknown'),true) WHERE id=$1 AND status='accepted'",[scope.id,ref]);
 if(!await eligible(pool,scope,digest,c)){await pool.query("UPDATE twilio_attempts SET status='unavailable' WHERE ref=$1",[ref]);return result('unavailable','Request closed or recipient changed before submission.',ref);}
 const r=await twilioSend(c,phone,ref);
 const updated=await pool.query("UPDATE twilio_attempts SET call_sid=COALESCE(call_sid,$2::text),status=CASE WHEN status='processing' THEN $3 ELSE status END,updated_at=now() WHERE ref=$1 AND (call_sid IS NULL OR $2::text IS NULL OR call_sid=$2::text) RETURNING status,call_sid,acknowledged_at",[ref,r.sid||null,r.status]);
 if(!updated.rowCount)return result('unknown','Twilio attempt correlation could not be confirmed; not resent.',ref);
 const row=updated.rows[0];
 if(row.acknowledged_at)return result('acknowledged','Recipient pressed 1; arrival or action is not confirmed.',ref,row.call_sid);
 if(row.status==='completed'||row.status==='failed')return result(row.status,row.status==='completed'?'Call completed; human acknowledgement not confirmed.':'Twilio reported an unsuccessful call.',ref,row.call_sid||undefined);
 return {...r,reference:ref,provider:'twilio',recipientDigest:digest};
}
export async function twilioVoiceReceipt(ref:string):Promise<Delivery|null>{
 if(!attemptRef(ref))return null;
 const a=(await pool.query("SELECT * FROM twilio_attempts WHERE ref=$1",[ref])).rows[0];if(!a)return null;
 if(a.acknowledged_at)return result('acknowledged','Recipient pressed 1; arrival or action is not confirmed.',ref,a.call_sid);
 if(a.status==='completed'||a.status==='failed')return result(a.status,a.status==='completed'?'Call completed; human acknowledgement not confirmed.':'Twilio reported an unsuccessful call.',ref,a.call_sid||undefined);
 const c=twilioConfig('production');
 if(!c||a.account_sid!==c.account||a.from_number!==c.from||!callSid(a.call_sid))return null;
 const r=await twilioReceipt(c,a.call_sid,a.to_digest);
 if(r&&['failed','completed'].includes(r.status)){await pool.query("UPDATE twilio_attempts SET status=$2,updated_at=now() WHERE ref=$1 AND acknowledged_at IS NULL AND status NOT IN ('failed','completed')",[ref,r.status]);return {...r,reference:ref};}
 return null;
}
const form=(b:any):b is Record<string,string>=>b&&typeof b==='object'&&Object.keys(b).length<=100&&Object.keys(b).every(k=>typeof b[k]==='string'&&b[k].length<=4000);
const xml=(res:any,text:string)=>res.set('Cache-Control','no-store').type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response>'+text+'</Response>');
const end=()=>twilioAlertSay('This Kavach alert is no longer active.')+'<Hangup/>';
export async function registerTwilioCallbacks(app:Express){
 await pool.query(`CREATE TABLE IF NOT EXISTS twilio_attempts(ref uuid PRIMARY KEY,kind text NOT NULL,scope_id uuid NOT NULL,recipient_id varchar NOT NULL,purpose text NOT NULL,to_digest text NOT NULL,account_sid text NOT NULL,from_number text NOT NULL,status text NOT NULL DEFAULT 'processing',call_sid text,answered_at timestamptz,acknowledged_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(kind,scope_id,recipient_id,purpose));
 CREATE UNIQUE INDEX IF NOT EXISTS twilio_unique_call ON twilio_attempts(call_sid) WHERE call_sid IS NOT NULL;`);
 app.post('/api/providers/twilio/:ref/:action',async(req,res)=>{
  const c=twilioConfig('production'),{ref,action}=req.params,b=req.body;
  if(!c?.origin||!attemptRef(ref)||!['answer','status','ack'].includes(action)||!req.is('application/x-www-form-urlencoded')||req.originalUrl.includes('?')||!form(b)||!validateTwilioSignature(c.origin+'/api/providers/twilio/'+ref+'/'+action,b,req.get('X-Twilio-Signature')||'',c.authToken)||!callSid(b.CallSid)||b.AccountSid!==c.account){res.sendStatus(403);return;}
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   const a=(await db.query("SELECT * FROM twilio_attempts WHERE ref=$1 AND created_at>now()-interval '24 hours' FOR UPDATE",[ref])).rows[0];
   if(!a||a.account_sid!==b.AccountSid||a.from_number!==b.From||typeof b.To!=='string'||digestPhone(b.To)!==a.to_digest||b.Direction&&b.Direction!=='outbound-api'||a.call_sid&&a.call_sid!==b.CallSid){await db.query('ROLLBACK');res.sendStatus(403);return;}
   await db.query("UPDATE twilio_attempts SET call_sid=COALESCE(call_sid,$2),updated_at=now() WHERE ref=$1",[ref,b.CallSid]);
   const active=await eligible(db,scopeFromRow(a),a.to_digest,c);
   if(action==='status'){
    const outcome=twilioStatus(b.CallStatus);
    if(['failed','completed'].includes(outcome.status))await db.query("UPDATE twilio_attempts SET status=CASE WHEN acknowledged_at IS NOT NULL THEN 'acknowledged' WHEN status IN ('failed','completed') THEN status ELSE $2 END,updated_at=now() WHERE ref=$1",[ref,outcome.status]);
    await db.query('COMMIT');res.sendStatus(204);return;
   }
   if(!active){await db.query('COMMIT');xml(res,end());return;}
   if(action==='answer'){
    if(['failed','completed','acknowledged'].includes(a.status)){await db.query('COMMIT');xml(res,end());return;}
    await db.query("UPDATE twilio_attempts SET answered_at=COALESCE(answered_at,now()) WHERE ref=$1",[ref]);
    await db.query('COMMIT');
    // No name, coordinates, URL or delivery claims are spoken by default; voicemail can hear the call.
    const spoken=a.purpose==='guardian'?'Kavach trusted-contact alert. A person you agreed to support requested help. Please check on them directly. If there is immediate danger, call 112.':'There is a community help request in Kavach. Open the app to review it.';
    xml(res,twilioAlertSay(spoken+' This is not emergency service dispatch.')+'<Gather input="dtmf" numDigits="1" timeout="8" actionOnEmptyResult="true" method="POST" action="'+escapeTwiml(c.origin+'/api/providers/twilio/'+ref+'/ack')+'">'+twilioAlertSay('Press 1 to acknowledge hearing this message.')+'</Gather><Hangup/>');return;
   }
   const acknowledged=!!a.answered_at&&b.Digits==='1'&&!b.SpeechResult;
   if(acknowledged)await db.query("UPDATE twilio_attempts SET acknowledged_at=COALESCE(acknowledged_at,now()),status='acknowledged' WHERE ref=$1",[ref]);
   await db.query('COMMIT');
   xml(res,twilioAlertSay(acknowledged?'Thank you for acknowledging. Please contact the person directly.':'No acknowledgement was recorded.')+'<Hangup/>');
  }catch{await db.query('ROLLBACK').catch(()=>{});res.sendStatus(503);}finally{db.release();}
 });
}
