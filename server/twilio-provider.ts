import {createHmac,timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';
import {indiaMobile,digestPhone,publicOrigin,type Delivery} from './providers';
export const TEST_TWIML='<Response><Say voice="woman" language="en-US">This is a Kavach test call. There is no emergency. Here is a synthetic example: Demo User requested a check-in. Example latitude 28.600, longitude 77.200. These are sample coordinates, not a real location being shared. No SMS or WhatsApp message was sent by this test. Thank you for testing Kavach. Goodbye.</Say><Hangup/></Response>';
export type TwilioConfig={mode:'test'|'production';account:string;authToken:string;apiUser:string;apiSecret:string;from:string;recipients:string[];origin:string|null;testUrl:string|null;testUrlKind:"bin"|"public"|null;standardTestOptions:boolean};
const accountSid=(v:unknown):v is string=>typeof v==='string'&&/^AC[0-9a-fA-F]{32}$/.test(v);
export const callSid=(v:unknown):v is string=>typeof v==='string'&&/^CA[0-9a-fA-F]{32}$/.test(v);
export const attemptRef=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const e164=(v:unknown):v is string=>typeof v==='string'&&/^\+[1-9]\d{7,14}$/.test(v);
const selection=()=>process.env.VOICE_PROVIDER||'plivo';
const binUrl=(v:string|undefined)=>/^https:\/\/handler\.twilio\.com\/twiml\/EH[0-9a-fA-F]{32}$/.test(v||'')?v!:null;
const trialPublicUrl=(v:string|undefined,origin:string|undefined)=>{
 try{const u=new URL(origin||'');if(u.protocol!=='https:'||u.pathname!=='/'||u.username||u.password||u.search||u.hash||!u.hostname.includes('.')||u.port||isIP(u.hostname)||/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(u.hostname)||u.hostname.endsWith('.local')||u.hostname.endsWith('.internal'))return null;
  const expected=u.origin+'/api/providers/twilio/trial-message';return v===expected?expected:null;
 }catch{return null;}
};
export function twilioConfig(mode:'test'|'production'):TwilioConfig|null{
 const e=process.env,origin=publicOrigin(),apiKey=e.TWILIO_API_KEY_SID,apiSecret=e.TWILIO_API_KEY_SECRET;
 if(selection()!=='twilio'||e.TWILIO_ENABLED!=='true'||e.TWILIO_MODE!==mode||!accountSid(e.TWILIO_ACCOUNT_SID)||!e.TWILIO_AUTH_TOKEN||e.TWILIO_AUTH_TOKEN.length<24||!e164(e.TWILIO_CALLER_ID))return null;
 if((apiKey||apiSecret)&&(!/^SK[0-9a-fA-F]{32}$/.test(apiKey||'')||!apiSecret||apiSecret.length<24))return null;
 const bin=mode==='test'?binUrl(e.TWILIO_TEST_TWIML_URL):null,publicUrl=mode==='test'?trialPublicUrl(e.TWILIO_TEST_TWIML_URL,e.TWILIO_TEST_PUBLIC_ORIGIN):null,testUrl=bin||publicUrl;
 if(mode==='test'&&(e.TWILIO_TEST_CALL_ENABLED!=='true'||e.LOCAL_DEMO!=='true'||!!e.VERCEL||!!e.TWILIO_TEST_TWIML_URL&&!testUrl||!testUrl&&e.TWILIO_TEST_INLINE_APPROVED!=='true'))return null;
 if(mode==='production'&&(e.TWILIO_APPROVED_USE_CASE!=='true'||e.NOTIFICATION_MODE!=='live'||!origin))return null;
 const raw=(e[mode==='test'?'TWILIO_TEST_RECIPIENTS':'TWILIO_VERIFIED_RECIPIENTS']||'').split(',').map(s=>s.trim()).filter(Boolean);
 const recipients=raw.map(indiaMobile);
 if(!raw.length||raw.some((v,i)=>!recipients[i]||recipients[i]===e.TWILIO_CALLER_ID)||mode==='test'&&raw.length!==1)return null;
 return {mode,account:e.TWILIO_ACCOUNT_SID,authToken:e.TWILIO_AUTH_TOKEN,apiUser:apiKey||e.TWILIO_ACCOUNT_SID,apiSecret:apiSecret||e.TWILIO_AUTH_TOKEN,from:e.TWILIO_CALLER_ID,recipients:recipients as string[],origin,testUrl,testUrlKind:bin?'bin':publicUrl?'public':null,standardTestOptions:!testUrl||e.TWILIO_TEST_STANDARD_OPTIONS_APPROVED==='true'};
}
export const approvedTwilioRecipient=(c:TwilioConfig,phone:string)=>{const n=indiaMobile(phone);return !!n&&n!==c.from&&c.recipients.includes(n);};
function api(c:TwilioConfig,part=''){return 'https://api.twilio.com/2010-04-01/Accounts/'+c.account+'/Calls'+part+'.json';}
const headers=(c:TwilioConfig)=>({Authorization:'Basic '+Buffer.from(c.apiUser+':'+c.apiSecret).toString('base64'),Accept:'application/json'});
const result=(status:Delivery['status'],detail:string):Delivery=>({status,detail,provider:'twilio'});
export function twilioStatus(value:unknown):Delivery{
 if(['busy','no-answer','failed','canceled','cancelled'].includes(String(value)))return result('failed','Twilio reported an unsuccessful call ('+String(value)+').');
 if(value==='completed')return result('completed','Twilio reports call completed; human acknowledgement is not confirmed.');
 if(['queued','initiated','ringing','in-progress'].includes(String(value)))return result('queued','Twilio call is '+String(value)+'; human acknowledgement is not confirmed.');
 return result('unknown','Twilio call outcome is not confirmed.');
}
export async function twilioSend(c:TwilioConfig,phone:string,ref?:string):Promise<Delivery>{
 const to=indiaMobile(phone);
 if(!to||!approvedTwilioRecipient(c,to))return result('unavailable','Twilio recipient is not on the verified and opted-in allowlist.');
 const body=new URLSearchParams({From:c.from,To:to});
 if(c.mode==='test'){
  if(c.testUrl){
   if(!await verifyTestBin(c))return result('unavailable','The controlled TwiML URL could not be verified against the exact test speech. No call attempted.');
   body.set('Url',c.testUrl);
  }else body.set('Twiml',TEST_TWIML);
  if(c.standardTestOptions){body.set('Timeout','30');body.set('TimeLimit','90');body.set('Record','false');}
 }
 else{
  if(!c.origin||!attemptRef(ref))return result('unavailable','Approved public Twilio callback setup is required.');
  const base=c.origin+'/api/providers/twilio/'+ref;
  body.set('Url',base+'/answer');body.set('Method','POST');body.set('StatusCallback',base+'/status');body.set('StatusCallbackMethod','POST');
  for(const event of ['initiated','ringing','answered','completed'])body.append('StatusCallbackEvent',event);
  body.set('Timeout','30');body.set('TimeLimit','75');body.set('Record','false');
 }
 try{
  const r=await fetch(api(c),{method:'POST',headers:{...headers(c),'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),redirect:'error',signal:AbortSignal.timeout(10000)});
  const d=await r.json().catch(()=>null);
  if(!r.ok){
   const definite=r.status>=400&&r.status<500&&r.status!==408&&r.status!==429&&Number.isInteger(d?.code);
   return result(definite?'failed':'unknown',definite?'Twilio rejected call submission ('+r.status+', code '+d.code+'). No automatic retry.':'Twilio submission outcome unknown. Not resent.');
  }
  if(!callSid(d?.sid)||d.account_sid!==c.account||d.to!==to||d.from!==c.from||d.direction&&d.direction!=='outbound-api')return result('unknown','Twilio response could not be safely correlated; not resent.');
  return {...twilioStatus(d.status),sid:d.sid,reference:ref,recipientDigest:digestPhone(to)!};
 }catch{return result('unknown','Twilio submission outcome unknown. Not resent.');}
}
export async function twilioReceipt(c:TwilioConfig,sid:string,expected:string):Promise<Delivery|null>{
 if(!callSid(sid))return null;
 const digest=/^[a-f0-9]{64}$/.test(expected)?expected:digestPhone(expected);
 if(!digest)return null;
 try{
  const r=await fetch(api(c,'/'+sid),{headers:headers(c),redirect:'error',signal:AbortSignal.timeout(4000)});
  if(!r.ok)return null;
  const d=await r.json();
  if(d.sid!==sid||d.account_sid!==c.account||typeof d.to!=='string'||digestPhone(d.to)!==digest||d.from!==c.from||d.direction&&d.direction!=='outbound-api')return null;
  return {...twilioStatus(d.status),sid,recipientDigest:digest};
 }catch{return null;}
}
// Official form-POST signature: full configured callback URL + sorted name/value pairs,
// HMAC-SHA1 with the account Auth Token (API key secret is NOT the signing token).
export function twilioSignature(url:string,params:Record<string,string>,secret:string){
 const flat=Object.keys(params).sort().map(k=>k+params[k]).join('');
 return createHmac('sha1',secret).update(url+flat).digest('base64');
}
export function validateTwilioSignature(url:string,params:Record<string,string>,signature:string,secret:string){
 if(!secret||!signature||signature.length>100)return false;
 const a=Buffer.from(signature),b=Buffer.from(twilioSignature(url,params,secret));
 return a.length===b.length&&timingSafeEqual(a,b);
}

// Twilio-hosted Bins require an authentic signed render request. No call is placed
// by this preflight; reject any changed instructions, templates or extra verbs.
const canonicalXml=(s:string)=>s.trim().replace(/^<\?xml[^?]*\?>\s*/i,'').replace(/>\s+</g,'><').replace(/<Hangup\s*\/>/g,'<Hangup/>');
export async function verifyTestBin(c:TwilioConfig){
 if(!c.testUrl||c.testUrlKind==='bin'&&binUrl(c.testUrl)!==c.testUrl||c.testUrlKind==='public'&&trialPublicUrl(c.testUrl,process.env.TWILIO_TEST_PUBLIC_ORIGIN)!==c.testUrl||!c.testUrlKind)return false;
 const params=c.testUrlKind==='bin'?{AccountSid:c.account}:{};
 try{const r=await fetch(c.testUrl,{method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded',...(c.testUrlKind==='bin'?{'X-Twilio-Signature':twilioSignature(c.testUrl,params as Record<string,string>,c.authToken)}:{})},body:new URLSearchParams(params as Record<string,string>).toString(),signal:AbortSignal.timeout(5000)});if(!r.ok)return false;
 const content=await r.text();return content.length<5000&&canonicalXml(content)===canonicalXml(TEST_TWIML);
 }catch{return false;}
}
