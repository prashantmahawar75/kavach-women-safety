// Local disposable test only: no outbound network operation may escape the fixture.
import fs from 'node:fs';import {randomUUID} from 'node:crypto';
const capture=process.env.KAVACH_WA_CAPTURE;if(!capture?.includes('kavach-wa-fixture-'))throw Error('Synthetic WhatsApp fixture only');
const real=globalThis.fetch,log=x=>fs.appendFileSync(capture,JSON.stringify(x)+'\n'),reply=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});
const bodyText='Kavach: A person you opted in to support requested a private check-in. Review their temporary link and contact them directly. Delivery may be delayed. Kavach is not an emergency service. Reply STOP to stop WhatsApp messages.';
globalThis.fetch=async(input,init={})=>{
 const u=new URL(String(input));if(u.hostname==='127.0.0.1'||u.hostname==='localhost')return real(input,init);
 const mode=fs.readFileSync(capture+'.mode','utf8').trim();
 if(u.origin==='https://graph.facebook.com'&&u.pathname.endsWith('/message_templates')){
   log({kind:'template-check',mode});
   if(mode==='slow-template')await new Promise(r=>setTimeout(r,900));
   return reply({data:[{name:process.env.WHATSAPP_TEMPLATE_NAME,language:process.env.WHATSAPP_TEMPLATE_LANGUAGE,status:mode==='paused'?'PAUSED':'APPROVED',category:'UTILITY',message_send_ttl_seconds:120,components:[{type:'BODY',text:bodyText},{type:'BUTTONS',buttons:[{type:'URL',text:'View check-in',url:process.env.PUBLIC_APP_URL+'/api/whatsapp-alert/{{1}}'}]}]}]});
 }
 if(u.origin==='https://graph.facebook.com'&&u.pathname.endsWith('/messages')){
  const body=JSON.parse(String(init.body)),id='wamid.'+randomUUID().replaceAll('-','')+'=';
  log({kind:'whatsapp',id,body});
  if(mode==='unknown')return reply({},503);
  if(mode==='failed')return reply({error:{code:132001}},400);
  if(mode==='rate')return reply({error:{code:130429}},429);
  if(mode==='delay-response')await new Promise(r=>setTimeout(r,1000));
  return reply({messages:[{id,message_status:'accepted'}],contacts:[{wa_id:body.to}]});
 }
 if(u.origin==='https://api.brevo.com'){log({kind:'email',body:JSON.parse(String(init.body))});return reply({messageId:'synthetic-'+randomUUID()},201);}
 throw Error('Blocked all other non-loopback network requests.');
};
