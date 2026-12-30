import type {Express} from 'express';
import {randomUUID} from 'node:crypto';
import {pool} from './db';
import {callOutcome,digestPhone,plivoCallReceipt,plivoSend,publicOrigin,validatePlivoSignature,validId,voiceReady,type Delivery} from './providers';
import {scopeActive,scopeFromRow,type Scope} from './notification-scope';
const paramsSql='kind,scope_id,recipient_id,purpose,to_digest,from_number';
const form=(b:any):b is Record<string,string>=>b&&typeof b==='object'&&Object.keys(b).length<=50&&Object.keys(b).every(k=>typeof b[k]==='string'&&b[k].length<=1000);
const xml=(res:any,body:string)=>res.set('Cache-Control','no-store').type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response>'+body+'</Response>');
const end='<Speak>This Kavach alert is no longer active.</Speak><Hangup/>';
const num=(p:string)=>p.replace(/[^0-9]/g,'');
export async function startVoice(scope:Scope,phone:string):Promise<Delivery>{
 if(!voiceReady())return {status:'unavailable',detail:'Plivo voice is not configured.',provider:'plivo'};
 const digest=digestPhone(phone);if(!digest)return {status:'failed',detail:'India domestic mobile number required.',provider:'plivo'};
 if(!await scopeActive(scope))return {status:'unavailable',detail:'Request is no longer active.',provider:'plivo'};
 const oldTwilio=(await pool.query('SELECT ref,call_sid FROM twilio_attempts WHERE kind=$1 AND scope_id=$2 AND recipient_id=$3 AND purpose=$4',[scope.kind,scope.id,scope.recipient,scope.purpose])).rows[0];
 if(oldTwilio)return {status:'unknown',detail:'An existing Twilio attempt was retained; no second voice call.',provider:'twilio',reference:oldTwilio.ref,sid:oldTwilio.call_sid||undefined};
 const ref=randomUUID(),inserted=await pool.query('INSERT INTO plivo_attempts(ref,'+paramsSql+') VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(kind,scope_id,recipient_id,purpose) DO NOTHING RETURNING ref',[ref,scope.kind,scope.id,scope.recipient,scope.purpose,digest,process.env.PLIVO_CALLER_ID]);
 if(!inserted.rowCount){const old=(await pool.query('SELECT ref,request_id,status FROM plivo_attempts WHERE kind=$1 AND scope_id=$2 AND recipient_id=$3 AND purpose=$4',[scope.kind,scope.id,scope.recipient,scope.purpose])).rows[0];return {status:'unknown',detail:'Existing call attempt retained; not resent.',reference:old?.ref,sid:old?.request_id||undefined,provider:'plivo'};}
 if(!await scopeActive(scope)){await pool.query("UPDATE plivo_attempts SET status='unavailable' WHERE ref=$1",[ref]);return {status:'unavailable',detail:'Request closed before submission.',reference:ref,provider:'plivo'};}
 // Persist correlation before calling the carrier. A crash cannot orphan a known voice attempt.
 if(scope.kind==='sos')await pool.query("UPDATE emergency_messages SET provider_name='plivo',provider_reference=$4 WHERE event_id=$1 AND recipient_id=$2 AND purpose=$3 AND channel='call' AND status='processing'",[scope.id,scope.recipient,scope.purpose,ref]);
 else await pool.query("UPDATE help_bookings SET notification_status=jsonb_set(coalesce(notification_status,'{}'::jsonb),'{call}',jsonb_build_object('provider','plivo','reference',$2::text,'status','unknown'),true) WHERE id=$1 AND status='accepted'",[scope.id,ref]);
 if(!await scopeActive(scope)){await pool.query("UPDATE plivo_attempts SET status='unavailable' WHERE ref=$1",[ref]);return {status:'unavailable',detail:'Request closed before submission.',provider:'plivo',reference:ref};}
 const r=await plivoSend(phone,ref);const updated=await pool.query("UPDATE plivo_attempts SET request_id=COALESCE(request_id,$2::text),status=CASE WHEN status='processing' THEN $3 ELSE status END,updated_at=now() WHERE ref=$1 AND (request_id IS NULL OR $2::text IS NULL OR request_id=$2::text) RETURNING ref",[ref,r.sid||null,r.status]);if(!updated.rowCount)return {status:'unknown',detail:'Provider request reference could not be reconciled; not resent.',provider:'plivo',reference:ref};
 return {...r,reference:ref,provider:'plivo'};
}
export async function voiceReceipt(ref:string):Promise<Delivery|null>{
 if(!validId(ref))return null;
 const a=(await pool.query("SELECT status,request_id,call_id,acknowledged_at,answered_at FROM plivo_attempts WHERE ref=$1",[ref])).rows[0];if(!a)return null;
 const detail=():Delivery|null=>a.acknowledged_at?{status:'acknowledged',detail:'Recipient pressed 1; arrival or action is not confirmed.',provider:'plivo',reference:ref,sid:a.request_id||undefined}:a.status==='failed'?{status:'failed',detail:'Provider reported an unsuccessful call.',provider:'plivo',reference:ref,sid:a.request_id||undefined}:a.status==='completed'?{status:'completed',detail:'Call completed; no human acknowledgement recorded.',provider:'plivo',reference:ref,sid:a.request_id||undefined}:null;
 if(detail())return detail();
 if(a.call_id){const receipt=await plivoCallReceipt(a.call_id);if(receipt&&['failed','completed'].includes(receipt.status)){await pool.query("UPDATE plivo_attempts SET status=$2,updated_at=now() WHERE ref=$1 AND acknowledged_at IS NULL AND status NOT IN ('failed','completed')",[ref,receipt.status]);return {...receipt,reference:ref,sid:a.request_id||undefined};}}
 return null;
}
export async function registerVoiceCallbacks(app:Express){
 await pool.query(`CREATE TABLE IF NOT EXISTS plivo_attempts(ref uuid PRIMARY KEY,kind text NOT NULL,scope_id uuid NOT NULL,recipient_id varchar NOT NULL,purpose text NOT NULL,to_digest text NOT NULL,from_number text NOT NULL,status text NOT NULL DEFAULT 'processing',request_id text,call_id text,answered_at timestamptz,acknowledged_at timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),UNIQUE(kind,scope_id,recipient_id,purpose));
 CREATE UNIQUE INDEX IF NOT EXISTS plivo_unique_call ON plivo_attempts(call_id) WHERE call_id IS NOT NULL;
 CREATE TABLE IF NOT EXISTS plivo_webhook_seen(ref uuid NOT NULL,nonce text NOT NULL,action text NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(ref,nonce));`);
 app.post('/api/providers/plivo/:ref/:action',async(req,res)=>{
  const {ref,action}=req.params,base=publicOrigin(),secret=process.env.PLIVO_AUTH_TOKEN;
  if(!base||!secret||!['answer','ring','ack','hangup'].includes(action)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ref)||!form(req.body)||req.originalUrl.includes('?')){res.sendStatus(403);return;}
  const nonce=req.get('X-Plivo-Signature-V3-Nonce')||'',signature=req.get('X-Plivo-Signature-V3')||'';
  if(!validatePlivoSignature(base+'/api/providers/plivo/'+ref+'/'+action,req.body,nonce,signature,secret)){res.sendStatus(403);return;}
  const b=req.body,c=await pool.connect();
  try{await c.query('BEGIN');const a=(await c.query("SELECT * FROM plivo_attempts WHERE ref=$1 AND created_at>now()-interval '24 hours' FOR UPDATE",[ref])).rows[0];
   const requestId=b.RequestUUID||b.ALegRequestUUID,callId=b.CallUUID;
   if(!a||!validId(callId)||!b.To||!b.From||digestPhone(b.To)!==a.to_digest||num(b.From)!==num(a.from_number)||(a.call_id&&a.call_id!==callId)||(!a.call_id&&!validId(requestId))||(requestId&&!validId(requestId))||(a.request_id&&requestId&&requestId!==a.request_id)){await c.query('ROLLBACK');res.sendStatus(403);return;}
   const fresh=(await c.query('INSERT INTO plivo_webhook_seen(ref,nonce,action) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING ref',[ref,nonce,action])).rowCount;
   if(fresh)await c.query("UPDATE plivo_attempts SET call_id=COALESCE(call_id,$2),request_id=COALESCE(request_id,$3),updated_at=now() WHERE ref=$1",[ref,callId,requestId&&validId(requestId)?requestId:null]);
   const active=await scopeActive(scopeFromRow(a),c);
   if(action==='answer'&&active&&fresh)await c.query("UPDATE plivo_attempts SET answered_at=COALESCE(answered_at,now()) WHERE ref=$1 AND status NOT IN ('failed','completed')",[ref]);
   const acknowledged=action==='ack'&&active&&!!a.answered_at&&b.Digits==='1'&&b.InputType==='dtmf'&&(!!fresh||!!a.acknowledged_at);
   if(acknowledged&&fresh)await c.query("UPDATE plivo_attempts SET acknowledged_at=COALESCE(acknowledged_at,now()),status='acknowledged',updated_at=now() WHERE ref=$1",[ref]);
   if(action==='hangup'&&fresh){const r=callOutcome(b);if(r.status!=='queued')await c.query("UPDATE plivo_attempts SET status=CASE WHEN acknowledged_at IS NOT NULL THEN 'acknowledged' WHEN status IN ('failed','completed') THEN status ELSE $2 END,updated_at=now() WHERE ref=$1",[ref,r.status]);}
   await c.query('COMMIT');
   if(action==='ring'||action==='hangup'){res.sendStatus(204);return;}
   if(!active||a.status==='failed'||a.status==='completed'&&action!=='ack'){xml(res,end);return;}
   if(action==='ack'){xml(res,acknowledged?'<Speak>Thank you for acknowledging. Please review the Kavach app or contact the person directly.</Speak><Hangup/>':'<Speak>No acknowledgement recorded. Please review Kavach.</Speak><Hangup/>');return;}
   const text=a.purpose==='guardian'?'A trusted contact has requested help through Kavach. Please contact them directly.':'There is a community help request in Kavach. Open the app to review it.';
   xml(res,'<GetInput action="'+base+'/api/providers/plivo/'+ref+'/ack" method="POST" inputType="dtmf" numDigits="1" executionTimeout="8" retries="0"><Speak>'+text+' Press 1 to acknowledge hearing this message. This is not an emergency service dispatch.</Speak></GetInput><Speak>No acknowledgement was recorded.</Speak><Hangup/>');
  }catch{await c.query('ROLLBACK').catch(()=>{});res.sendStatus(503);}finally{c.release();}
 });
}
