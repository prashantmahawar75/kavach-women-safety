import {createHmac,timingSafeEqual} from 'node:crypto';
export type Purpose='guardian'|'offer'|'assignment'|'booking';
export type Delivery={status:'queued'|'delivered'|'completed'|'acknowledged'|'unavailable'|'failed'|'unknown'|'simulated';detail:string;sid?:string;provider?:'fast2sms'|'plivo'|'twilio'|'brevo';reference?:string;recipientDigest?:string};
export type Channel='sms'|'call';
export const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
export function indiaMobile(v:string){const s=v.replace(/[()\s-]/g,'');const m=/^(?:\+?91)?([6-9]\d{9})$/.exec(s);return m?'+91'+m[1]:null;}
export function publicOrigin(){try{const u=new URL(process.env.PUBLIC_APP_URL||'');return u.protocol==='https:'&&u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:null;}catch{return null;}}
export const digestPhone=(p:string)=>{const n=indiaMobile(p);return n?createHmac('sha256',process.env.JWT_SECRET||'synthetic-test-only').update(n).digest('hex'):null;};
const smsId=(purpose:string)=>process.env['FAST2SMS_'+purpose.toUpperCase()+'_MESSAGE_ID'];
export function smsReady(purpose:string){const e=process.env;return e.FAST2SMS_ENABLED==='true'&&!!e.FAST2SMS_API_KEY&&/^[a-zA-Z]{3,6}$/.test(e.FAST2SMS_SENDER_ID||'')&&/^\d{19}$/.test(e.FAST2SMS_DLT_ENTITY_ID||'')&&/^\d{1,12}$/.test(smsId(purpose)||'')&&(purpose!=='guardian'||!!publicOrigin());}
export function voiceReady(){const e=process.env;return e.PLIVO_ENABLED==='true'&&!!(e.PLIVO_AUTH_ID&&e.PLIVO_AUTH_TOKEN&&publicOrigin())&&/^\+91[1-9]\d{9}$/.test(e.PLIVO_CALLER_ID||'');}
const result=(status:Delivery['status'],detail:string,provider:Delivery['provider']):Delivery=>({status,detail,provider});
function rejected(r:Response){return r.status>=400&&r.status<500&&r.status!==408&&r.status!==429;}
export async function fast2smsSend(phone:string,purpose:string,token:string,ref:string):Promise<Delivery>{
 const provider='fast2sms',to=indiaMobile(phone);
 if(!to)return result('failed','India domestic mobile number required.',provider);
 if(!smsReady(purpose))return result('unavailable','Approved Fast2SMS DLT configuration is missing.',provider);
 if(purpose==='guardian'&&!/^[a-zA-Z0-9_-]{28}$/.test(token))return result('unavailable','No approved, expiring guardian link is available.',provider);
 const body={route:'dlt',sender_id:process.env.FAST2SMS_SENDER_ID,message:smsId(purpose),...(purpose==='guardian'?{variables_values:token}:{}),numbers:to.slice(3),udf1:ref};
 try{const r=await fetch('https://www.fast2sms.com/dev/bulkV2',{method:'POST',headers:{authorization:process.env.FAST2SMS_API_KEY!,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});const data=await r.json().catch(()=>null);
 if(!r.ok)return result(rejected(r)?'failed':'unknown',rejected(r)?'Fast2SMS rejected submission ('+r.status+').':'SMS submission outcome unknown; not resent.',provider);
 if(data?.return===true&&validId(data.request_id))return {...result('queued','Fast2SMS accepted; operator receipt not yet confirmed.',provider),sid:data.request_id,recipientDigest:digestPhone(to)!};
 if(data?.return===false)return result('failed','Fast2SMS explicitly rejected submission.',provider);
 return result('unknown','Unrecognized provider response; not resent.',provider);
 }catch{return result('unknown','SMS submission timed out or could not be confirmed; not resent.',provider);}
}
export async function fast2smsReceipt(sid:string,expected:string):Promise<Delivery|null>{
 if(!validId(sid)||!process.env.FAST2SMS_API_KEY)return null;const hash=/^[a-f0-9]{64}$/.test(expected)?expected:digestPhone(expected);if(!hash)return null;
 try{const r=await fetch('https://www.fast2sms.com/dev/dlr/'+encodeURIComponent(sid),{headers:{authorization:process.env.FAST2SMS_API_KEY,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(4000)});if(!r.ok)return null;const d=await r.json();if(d.success!==true||!Array.isArray(d.data))return null;
 const record=d.data.find((a:any)=>a.request_id===sid&&a.route==='dlt'),row=record?.delivery_status?.find((v:any)=>digestPhone(String(v.mobile))===hash);if(!row)return null;const status=String(row.status).toLowerCase();if(status==='delivered')return {...result('delivered','Operator confirmed SMS delivery; read receipt not confirmed.','fast2sms'),sid};if(status==='failed')return {...result('failed','Operator reported SMS delivery failure.','fast2sms'),sid};return null;
 }catch{return null;}
}
const apiBase=()=> 'https://api.plivo.com/v1/Account/'+encodeURIComponent(process.env.PLIVO_AUTH_ID||'')+'/';
const basic=()=> 'Basic '+Buffer.from(process.env.PLIVO_AUTH_ID+':'+process.env.PLIVO_AUTH_TOKEN).toString('base64');
export async function plivoSend(phone:string,ref:string):Promise<Delivery>{
 const provider='plivo',to=indiaMobile(phone),from=process.env.PLIVO_CALLER_ID;
 if(!to||to===from)return result('failed','A distinct Indian mobile recipient is required.',provider);
 if(!voiceReady()||!validId(ref))return result('unavailable','Approved Plivo caller ID or callback setup is missing.',provider);
 const base=publicOrigin()+'/api/providers/plivo/'+encodeURIComponent(ref);
 try{const r=await fetch(apiBase()+'Call/',{method:'POST',headers:{authorization:basic(),'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({from,to,answer_url:base+'/answer',answer_method:'POST',ring_url:base+'/ring',ring_method:'POST',hangup_url:base+'/hangup',hangup_method:'POST',ring_timeout:30,time_limit:60}),redirect:'error',signal:AbortSignal.timeout(10000)});const d=await r.json().catch(()=>null);if(!r.ok)return result(rejected(r)?'failed':'unknown',rejected(r)?'Plivo rejected submission ('+r.status+').':'Call submission outcome unknown; not resent.',provider);
 const sid=Array.isArray(d?.request_uuid)&&d.request_uuid.length===1?d.request_uuid[0]:d?.request_uuid;
 return validId(sid)?{...result('queued','Plivo accepted; call answer or acknowledgement is not confirmed.',provider),sid,reference:ref}:{...result('unknown','Call response lacked a usable request ID; not resent.',provider),reference:ref};
 }catch{return {...result('unknown','Call submission outcome unknown; not resent.',provider),reference:ref};}
}
export function callOutcome(b:Record<string,any>):Delivery{
 const s=String(b.CallStatus||b.call_status||'').toLowerCase().replace(/_/g,'-'),cause=String(b.HangupCauseName||b.hangup_cause_name||'').toLowerCase();
 if(/no[- _]?answer|busy|rejected|cancel|failed|unallocated|unreachable|invalid|not[- _]?answered/.test(s+' '+cause))return result('failed','Provider reported an unsuccessful call.','plivo');
 const terminal=s==='completed'||typeof b.end_time==='string'&&b.end_time.trim().length>0&&!!b.hangup_cause_name;
 if(terminal&&(b.AnswerTime||b.answer_time||Number(b.bill_duration)>0))return result('completed','Call completed; human acknowledgement not confirmed.','plivo');
 if(terminal)return result('unknown','Call ended without confirmed answer or acknowledgement.','plivo');
 return result('queued','Call status is not final.','plivo');
}
export async function plivoCallReceipt(callId:string):Promise<Delivery|null>{
 if(!validId(callId)||!process.env.PLIVO_AUTH_ID||!process.env.PLIVO_AUTH_TOKEN)return null;
 try{const r=await fetch(apiBase()+'Call/'+encodeURIComponent(callId)+'/',{headers:{authorization:basic(),Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(4000)});if(!r.ok)return null;const b=await r.json();if(b.call_uuid!==callId)return null;return callOutcome(b);}catch{return null;}
}
// SDK-compatible V3 POST construction; callbacks have fixed URLs and form values.
export function plivoSignature(url:string,params:Record<string,string>,nonce:string,secret:string){
 const flat=Object.keys(params).sort().map(k=>k+params[k]).join('');
 return createHmac('sha256',secret).update(url+(flat?'?'+flat:'')+'.'+nonce).digest('base64');
}
export function validatePlivoSignature(url:string,params:Record<string,string>,nonce:string,signature:string,secret:string){
 if(!secret||!nonce||nonce.length>256||!signature||signature.length>1024)return false;const expected=Buffer.from(plivoSignature(url,params,nonce,secret));
 return signature.split(',').some(s=>{const actual=Buffer.from(s.trim());return actual.length===expected.length&&timingSafeEqual(actual,expected);});
}
