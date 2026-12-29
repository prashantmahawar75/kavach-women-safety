export type Delivery = {status:'queued'|'unavailable'|'failed'|'unknown';detail?:string;sid?:string};
export function normalizePhone(value: string) {const p=value.replace(/[\s()-]/g,'');return /^\d{10}$/.test(p)?`+91${p}`:/^91\d{10}$/.test(p)?`+${p}`:p;}
export async function exotelSend(channel:'sms'|'call',to:string,message:string):Promise<Delivery> {
 const env=process.env;
 if(env.EXOTEL_ENABLED!=='true') return {status:'unavailable',detail:'Exotel delivery is disabled'};
 if(!env.EXOTEL_API_KEY||!env.EXOTEL_API_TOKEN||!env.EXOTEL_ACCOUNT_SID)return {status:'unavailable',detail:'Exotel credentials are missing'};
 const base=env.EXOTEL_BASE_URL||'https://api.exotel.com';
 if(!['https://api.exotel.com','https://api.in.exotel.com'].includes(base))return {status:'failed',detail:'Invalid Exotel region host'};
 to=normalizePhone(to);if(!/^\+[1-9]\d{7,14}$/.test(to))return {status:'failed',detail:'Invalid recipient phone number'};
 let body:URLSearchParams;
 if(channel==='call') {
  if(!env.EXOTEL_CALLER_ID||env.EXOTEL_CALLER_ID==='your_exophone'||!env.EXOTEL_FLOW_URL)return {status:'unavailable',detail:'Configure an assigned ExoPhone and a spoken-alert call flow URL'};
  body=new URLSearchParams({From:to,CallerId:env.EXOTEL_CALLER_ID,Url:env.EXOTEL_FLOW_URL,CallType:'trans',TimeLimit:'60',TimeOut:'30',CustomField:JSON.stringify({message})});
 } else {
  if(!env.EXOTEL_SMS_SENDER||!env.EXOTEL_DLT_ENTITY_ID||!env.EXOTEL_DLT_TEMPLATE_ID)return {status:'unavailable',detail:'Configure approved SMS sender, DLT entity and template'};
  body=new URLSearchParams({From:env.EXOTEL_SMS_SENDER,To:to,Body:message,DltEntityId:env.EXOTEL_DLT_ENTITY_ID,DltTemplateId:env.EXOTEL_DLT_TEMPLATE_ID});
 }
 try {
  const response=await fetch(`${base}/v1/Accounts/${encodeURIComponent(env.EXOTEL_ACCOUNT_SID)}/${channel==='call'?'Calls/connect':'Sms/send'}`,{method:'POST',headers:{Authorization:'Basic '+Buffer.from(`${env.EXOTEL_API_KEY}:${env.EXOTEL_API_TOKEN}`).toString('base64'),'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body,signal:AbortSignal.timeout(15000)});
  const data=await response.json().catch(()=>null);
  if(!response.ok)return {status:'failed',detail:response.status===401?'Exotel credentials were rejected (401)':`Exotel rejected the request (${response.status}, code ${data?.RestException?.Code||'unknown'})`};
  const record=data?.Call||data?.SMSMessage;
  if(!record?.Sid)return {status:'unknown',detail:'Provider response did not include a tracking ID'};
  return {status:['failed','failed-dnd','undelivered'].includes(record.Status)?'failed':'queued',sid:record.Sid,detail:`Provider status: ${record.Status||'accepted'}`};
 }catch{return {status:'unknown',detail:'Provider response timed out or could not be read. Do not automatically resend.'};}
}
