import {createHmac,timingSafeEqual} from 'node:crypto';
import {indiaMobile,publicOrigin} from './providers';

// Only the specifically approved, truthful private check-in template can be sent.
export const WA_BODY='Kavach: A person you opted in to support requested a private check-in. Review their temporary link and contact them directly. Delivery may be delayed. Kavach is not an emergency service. Reply STOP to stop WhatsApp messages.';
export const WA_BUTTON='View check-in';
export type WhatsAppConfig={mode:'test'|'production';version:string;phoneId:string;wabaId:string;businessNumber:string;token:string;appSecret:string;verifyToken:string;name:string;language:string;origin:string;allowed:string[]};
const digits=(v:string|undefined)=>typeof v==='string'&&/^\d{6,30}$/.test(v);
export function whatsappConfig():WhatsAppConfig|null{
 const e=process.env,origin=publicOrigin(),mode=e.WHATSAPP_MODE,number=(e.WHATSAPP_BUSINESS_NUMBER||'').replace(/\+/,'');
 if(e.NOTIFICATION_MODE!=='live'||e.WHATSAPP_ENABLED!=='true'||!origin||(mode!=='test'&&mode!=='production')||(mode==='production'&&e.WHATSAPP_APPROVED_USE_CASE!=='true'))return null;
 if(!/^v\d{1,3}\.0$/.test(e.WHATSAPP_GRAPH_VERSION||'')||!digits(e.WHATSAPP_PHONE_NUMBER_ID)||!digits(e.WHATSAPP_WABA_ID)||!/^\d{8,15}$/.test(number)||!e.WHATSAPP_ACCESS_TOKEN||!e.WHATSAPP_APP_SECRET||e.WHATSAPP_APP_SECRET.length<16||!e.WHATSAPP_VERIFY_TOKEN||e.WHATSAPP_VERIFY_TOKEN.length<24||!/^[a-z0-9_]{1,128}$/.test(e.WHATSAPP_TEMPLATE_NAME||'')||!/^en(?:_[A-Z]{2})?$/.test(e.WHATSAPP_TEMPLATE_LANGUAGE||''))return null;
 const list=(e.WHATSAPP_TEST_RECIPIENTS||'').split(',').map(x=>x.trim()).filter(Boolean);
 const allow=list.map(indiaMobile);if(mode==='test'&&(!list.length||list.length>5||allow.some(x=>!x)))return null;
 return {mode,version:e.WHATSAPP_GRAPH_VERSION!,phoneId:e.WHATSAPP_PHONE_NUMBER_ID!,wabaId:e.WHATSAPP_WABA_ID!,businessNumber:number,token:e.WHATSAPP_ACCESS_TOKEN,appSecret:e.WHATSAPP_APP_SECRET,verifyToken:e.WHATSAPP_VERIFY_TOKEN,name:e.WHATSAPP_TEMPLATE_NAME!,language:e.WHATSAPP_TEMPLATE_LANGUAGE!,origin,allowed:allow.filter((x):x is string=>!!x)};
}
export const allowedRecipient=(c:WhatsAppConfig,number:string)=>{const n=indiaMobile(number);return !!n&&n.slice(1)!==c.businessNumber&&(c.mode==='production'||c.allowed.includes(n));};
export function verifyMetaSignature(raw:Buffer,signature:string,secret:string){if(!Buffer.isBuffer(raw)||!secret||!/^sha256=[a-f0-9]{64}$/.test(signature))return false;const expected=createHmac('sha256',secret).update(raw).digest(),supplied=Buffer.from(signature.slice(7),'hex');return timingSafeEqual(expected,supplied);}
export function constantString(a:string,b:string){if(!a||!b)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
const graph=(c:WhatsAppConfig,path:string)=>'https://graph.facebook.com/'+c.version+'/'+path;
const headers=(c:WhatsAppConfig)=>({Authorization:'Bearer '+c.token,Accept:'application/json'});
export async function approvedTemplate(c:WhatsAppConfig):Promise<number|null>{
 try{
  const query=new URLSearchParams({name:c.name,fields:'name,language,status,category,components,message_send_ttl_seconds,correct_category',limit:'100'});
  const r=await fetch(graph(c,c.wabaId+'/message_templates?'+query),{headers:headers(c),redirect:'error',signal:AbortSignal.timeout(5000)});if(!r.ok)return null;
  const data=await r.json();if(!Array.isArray(data.data))return null;
  // Match the exact language and template, not merely an approved ID with unrelated text.
  for(const t of data.data){if(t.name!==c.name||t.language!==c.language||t.status!=='APPROVED'||t.category!=='UTILITY'||t.correct_category&&t.correct_category!=='UTILITY')continue;
   const ttl=Number(t.message_send_ttl_seconds),parts=t.components;
   if(!Number.isInteger(ttl)||ttl<30||ttl>300||!Array.isArray(parts)||parts.length!==2)continue;
   const body=parts.find((p:any)=>p.type==='BODY'),buttons=parts.find((p:any)=>p.type==='BUTTONS');
   if(body?.text!==WA_BODY||!Array.isArray(buttons?.buttons)||buttons.buttons.length!==1)continue;
   const b=buttons.buttons[0];if(b?.type!=='URL'||b.text!==WA_BUTTON||b.url!==c.origin+'/api/whatsapp-alert/{{1}}')continue;
   return ttl;
  }
 }catch{}
 return null;
}
export type WAOutcome={status:'queued'|'retry'|'failed'|'unknown'|'unavailable';detail:string;messageId?:string};
export const validMessageId=(x:unknown):x is string=>typeof x==='string'&&/^wamid\.[A-Za-z0-9_\-+/=.]{1,400}$/.test(x);
export const validRef=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
export const validOpaqueLink=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{32}$/.test(x);
export async function sendWhatsAppTemplate(c:WhatsAppConfig,number:string,linkToken:string,ref:string):Promise<WAOutcome>{
 if(!allowedRecipient(c,number)||!validOpaqueLink(linkToken)||!validRef(ref))return {status:'unavailable',detail:'Recipient or private check-in scope is not eligible.'};
 const to=indiaMobile(number)!.slice(1);
 const body={messaging_product:'whatsapp',recipient_type:'individual',to,type:'template',template:{name:c.name,language:{code:c.language},components:[{type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:linkToken}]}]},biz_opaque_callback_data:ref};
 try{const r=await fetch(graph(c,c.phoneId+'/messages'),{method:'POST',headers:{...headers(c),'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(9000)});const d=await r.json().catch(()=>null);
  if(r.ok&&Array.isArray(d?.messages)&&d.messages.length===1&&validMessageId(d.messages[0].id)){
   const recipient=d.contacts?.[0]?.wa_id;if(recipient!==undefined&&indiaMobile(String(recipient))!==indiaMobile(number))return {status:'unknown',detail:'Meta response recipient did not match; not resent.'};
   return {status:'queued',detail:'Meta accepted the private check-in request. Delivery and help are not confirmed.',messageId:d.messages[0].id};
  }
  if(r.status===429&&[4,80007,130429,131056].includes(d?.error?.code)&&!d?.messages)return {status:'retry',detail:'Meta explicitly rate-limited this submission.'};
  if(r.status>=400&&r.status<500&&r.status!==408&&r.status!==429&&Number.isInteger(d?.error?.code)&&!d?.messages)return {status:'failed',detail:'Meta rejected the WhatsApp template submission.'};
  return {status:'unknown',detail:'WhatsApp submission outcome unknown; not resent.'};
 }catch{return {status:'unknown',detail:'WhatsApp submission outcome unknown; not resent.'};}
}
export type WAStatus='pending'|'processing'|'queued'|'retry'|'sent'|'delivered'|'read'|'failed'|'unknown'|'unavailable'|'cancelled'|'expired'|'simulated';
export function transitionWhatsAppStatus(old:WAStatus,next:string):WAStatus{
 if(!['sent','delivered','read','failed'].includes(next)||['cancelled','unavailable','expired','simulated'].includes(old))return old;
 if(old==='read')return 'read';if(old==='delivered')return next==='read'?'read':'delivered';
 if(next==='read'||next==='delivered')return next;
 if(old==='failed')return 'failed';
 if(next==='failed')return 'failed';
 return 'sent';
}
export function providerKey(value:string){return createHmac('sha256',process.env.JWT_SECRET||'synthetic-wa-only').update('wa-message:'+value).digest('hex');}
export function bsuidDigest(value:unknown){return typeof value==='string'&&/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(value)?createHmac('sha256',process.env.JWT_SECRET||'synthetic-wa-only').update('wa-user:'+value).digest('hex'):null;}
